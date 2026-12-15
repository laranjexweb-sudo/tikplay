"use strict";

const fs = require("fs");
const path = require("path");

const MAX_EVENT_IDS = 1500;
const MAX_GIFT_TYPES = 500;
const MAX_SLOTS = 15;
const BIG_GIFT_DIAMONDS = 2000;
const SPREAD_SLOT_ORDER = [0, 14, 7, 11, 2, 13, 5, 10, 1, 9, 3, 12, 4, 8, 6];
const LOWER_SLOT_ORDER = [13, 14, 10, 12, 11];
const ORNAMENT_SLOTS = [
  [170, 92], [139, 139], [201, 139], [105, 186], [170, 180], [235, 186],
  [80, 240], [140, 233], [200, 233], [260, 240], [105, 296], [170, 291],
  [235, 296], [61, 335], [279, 335],
];

function emptyState(roomId = "") {
  return { room_id: String(roomId || ""), total_diamonds: 0, gifts: [], event_ids: [], updated_at: Date.now() };
}

function normalizeState(raw, roomId) {
  if (!raw || (roomId && String(raw.room_id || "") !== String(roomId))) return emptyState(roomId);
  const gifts = Array.isArray(raw.gifts) ? raw.gifts.slice(0, MAX_GIFT_TYPES).map((item, index) => ({
    key: String(item.key || item.gift_id || item.gift_name || `gift-${index}`).slice(0, 100),
    gift_id: String(item.gift_id || "").slice(0, 80),
    name: String(item.name || item.gift_name || "Presente").slice(0, 100),
    emoji: String(item.emoji || "🎁").slice(0, 12),
    image: String(item.image || "").slice(0, 300),
    user: String(item.user || "Visitante").slice(0, 80),
    diamonds: Math.max(0, Math.floor(Number(item.diamonds ?? item.unit) || 0)),
    quantity: Math.max(0, Math.floor(Number(item.quantity ?? item.qty) || 0)),
    slot: Number.isInteger(Number(item.slot)) ? Math.max(-1, Math.min(MAX_SLOTS - 1, Number(item.slot))) : -1,
  })) : [];
  return {
    room_id: String(raw.room_id || roomId || "").slice(0, 128),
    total_diamonds: Math.max(0, Math.floor(Number(raw.total_diamonds) || 0)),
    gifts,
    event_ids: Array.isArray(raw.event_ids) ? raw.event_ids.map(id => String(id).slice(0, 200)).filter(Boolean).slice(-MAX_EVENT_IDS) : [],
    updated_at: Math.max(0, Number(raw.updated_at) || 0),
  };
}

function arrangeVisibleGifts(state) {
  const visible = state.gifts.filter(item => item.slot >= 0);
  const tieBreak = (left, right) => right.diamonds - left.diamonds || String(left.key).localeCompare(String(right.key));
  const large = visible.filter(item => item.diamonds > BIG_GIFT_DIAMONDS).sort(tieBreak);
  const regular = visible.filter(item => item.diamonds <= BIG_GIFT_DIAMONDS).sort(tieBreak);
  const remaining = new Set(ORNAMENT_SLOTS.map((_, index) => index));
  const lowerToUpperSlots = ORNAMENT_SLOTS
    .map((slot, index) => ({ index, y: slot[1] }))
    .sort((left, right) => right.y - left.y || left.index - right.index);

  const largeSlotOrder = [
    ...LOWER_SLOT_ORDER,
    ...lowerToUpperSlots.map(slot => slot.index).filter(index => !LOWER_SLOT_ORDER.includes(index)),
  ];
  large.forEach((item, index) => {
    item.slot = largeSlotOrder[index];
    remaining.delete(item.slot);
  });

  const spreadSlots = SPREAD_SLOT_ORDER.filter(index => remaining.has(index));
  regular.forEach((item, index) => { item.slot = spreadSlots[index]; });
}

function createDiamondTreeService(db) {
  function persist(tenant, state) {
    const saved = db.saveDiamondTreeLiveState(tenant.id, state);
    tenant.diamondTreeState = saved;
    return saved;
  }

  function loadState(tenant, roomId = "") {
    const room = String(roomId || "");
    const current = tenant.diamondTreeState;
    if (current && (!room || String(current.room_id || "") === room)) return current;
    const stored = db.getDiamondTreeLiveState(tenant.id);
    const state = normalizeState(stored, room || String(stored?.room_id || ""));
    tenant.diamondTreeState = state;
    return state;
  }

  function onLiveSessionStart(tenant, { room_id, new_live = false } = {}) {
    const roomId = String(room_id || "").slice(0, 128);
    if (!roomId) return { reset: false, state: loadState(tenant) };
    const old = db.getDiamondTreeLiveState(tenant.id);
    const changedRoom = String(old?.room_id || "") !== roomId;
    if (new_live === true || changedRoom) {
      const state = emptyState(roomId);
      persist(tenant, state);
      return { reset: true, state };
    }
    return { reset: false, state: loadState(tenant, roomId) };
  }

  function applyGift(tenant, message, image = "") {
    const roomId = String(message?.room_id || tenant.currentRoomId || "").slice(0, 128);
    if (!roomId) return null;
    const giftId = String(message.gift_id || "").slice(0, 80);
    const giftName = String(message.gift || message.gift_name || "Presente").slice(0, 100);
    const diamonds = Math.max(0, Math.floor(Number(message.diamond_count) || 0));
    const quantity = Math.max(1, Math.floor(Number(message.repeat_count) || 1));
    if (!diamonds || !Number.isSafeInteger(diamonds * quantity)) return null;

    const state = normalizeState(loadState(tenant, roomId), roomId);
    const eventId = String(message.event_id || "").slice(0, 200);
    if (eventId && state.event_ids.includes(eventId)) return null;
    if (eventId) state.event_ids.push(eventId);
    state.event_ids = state.event_ids.slice(-MAX_EVENT_IDS);

    const key = giftId || giftName.toLocaleLowerCase("pt-BR");
    state.total_diamonds = Math.min(Number.MAX_SAFE_INTEGER, state.total_diamonds + diamonds * quantity);
    let item = state.gifts.find(entry => entry.key === key);
    if (!item) {
      const occupied = new Set(state.gifts.filter(entry => entry.slot >= 0).map(entry => entry.slot));
      let slot = Array.from({ length: MAX_SLOTS }, (_, index) => index).find(index => !occupied.has(index));
      if (slot === undefined) {
        const visible = state.gifts.filter(entry => entry.slot >= 0).sort((a, b) => a.diamonds - b.diamonds);
        const weakest = visible[0];
        if (weakest && diamonds > weakest.diamonds) {
          slot = weakest.slot;
          weakest.slot = -1;
        }
      }
      item = {
        key, gift_id: giftId, name: giftName, emoji: String(message.emoji || "🎁").slice(0, 12),
        image: String(image || "").slice(0, 300), user: String(message.nickname || message.user || "Visitante").slice(0, 80),
        diamonds, quantity: 0, slot: slot === undefined ? -1 : slot,
      };
      state.gifts.push(item);
      if (state.gifts.length > MAX_GIFT_TYPES) state.gifts.splice(0, state.gifts.length - MAX_GIFT_TYPES);
    }
    item.quantity = Math.min(Number.MAX_SAFE_INTEGER, item.quantity + quantity);
    arrangeVisibleGifts(state);
    item.user = String(message.nickname || message.user || item.user).slice(0, 80);
    item.image = String(image || item.image || "").slice(0, 300);
    state.updated_at = Date.now();
    persist(tenant, state);
    return { state, event_id: eventId, before_diamonds: state.total_diamonds - diamonds * quantity };
  }

  function setGiftImage(tenant, { gift_id, gift_name, image, room_id } = {}) {
    const roomId = String(room_id || "").slice(0, 128);
    const imagePath = String(image || "");
    if (!roomId || !/^\/gift-images\/[a-zA-Z0-9_.-]{1,120}$/.test(imagePath)) return false;
    const state = tenant?.diamondTreeState;
    if (!state || String(state.room_id || "") !== roomId) return false;
    const giftId = String(gift_id || "").slice(0, 80);
    const giftName = String(gift_name || "").slice(0, 100);
    const nameKey = giftName.toLocaleLowerCase("pt-BR");
    const item = state.gifts.find(entry => giftId
      ? String(entry.gift_id || "") === giftId || entry.key === giftId
      : String(entry.name || "").toLocaleLowerCase("pt-BR") === nameKey);
    if (!item || item.image === imagePath) return false;
    item.image = imagePath;
    state.updated_at = Date.now();
    persist(tenant, state);
    return true;
  }

  function applyCapturedGiftImage(tenant, message, imagesDir) {
    const roomId = String(message?.room_id || "");
    const filename = String(message?.image_file || "");
    if (!roomId || roomId !== String(tenant?.currentRoomId || "")
      || !/^[a-zA-Z0-9_.-]{1,120}$/.test(filename)
      || filename === "." || filename === ".."
      || !fs.existsSync(path.join(imagesDir, filename))) return null;
    const image = `/gift-images/${filename}`;
    if (!setGiftImage(tenant, {
      gift_id: message.gift_id, gift_name: message.gift_name, image, room_id: roomId,
    })) return null;
    return {
      type: "diamond_tree_gift_image",
      gift_id: String(message.gift_id || "").slice(0, 80),
      gift_name: String(message.gift_name || "").slice(0, 100),
      image,
    };
  }

  function snapshot(tenant, roomId = "") {
    const settings = db.getDiamondTreeSettings(tenant.id);
    const activeRoom = String(roomId || "");
    const stored = db.getDiamondTreeLiveState(tenant.id);
    const state = activeRoom
      ? normalizeState(stored, activeRoom)
      : tenant.sessionStarted ? normalizeState(stored, String(stored?.room_id || "")) : emptyState();
    tenant.diamondTreeState = state;
    return { settings, state };
  }

  return { onLiveSessionStart, applyGift, setGiftImage, applyCapturedGiftImage, snapshot };
}

module.exports = { createDiamondTreeService };
