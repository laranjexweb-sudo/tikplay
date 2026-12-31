"use strict";

const crypto = require("crypto");

const MAX_GIFTS = 500;
const IMAGE_PATH = /^\/gift-images\/[a-zA-Z0-9_.-]{1,120}$/;

function localGiftImage(value) {
  let image = String(value || "").trim().replace(/\\/g, "/");
  if (IMAGE_PATH.test(image)) return image;
  image = image.replace(/^\/+/, "").replace(/^gift-images\//i, "");
  return /^[a-zA-Z0-9_.-]{1,120}$/.test(image) ? `/gift-images/${image}` : "";
}

function createGiftGalleryService(db) {
  function catalogGift(giftId) {
    try { return db.getGiftById(giftId) || {}; } catch { return {}; }
  }

  function normalizeState(raw) {
    if (!raw || typeof raw !== "object") return null;
    const gifts = Array.isArray(raw.gifts) ? raw.gifts.slice(0, MAX_GIFTS).map(item => {
      const giftId = String(item?.gift_id || "").slice(0, 80);
      const catalog = catalogGift(giftId);
      const image = localGiftImage(item?.image || catalog.icon_local);
      return {
        gift_id: giftId,
        name: String(item?.name || catalog.name_pt || catalog.name || "Presente").slice(0, 100),
        image,
        diamonds: Math.max(0, Math.floor(Number(item?.diamonds ?? catalog.diamond_count) || 0)),
        goal_count: Math.max(0, Math.floor(Number(item?.goal_count) || 0)),
        lit: item?.lit === true,
        sponsor_id: String(item?.sponsor_id || "0").slice(0, 80),
        illuminated_by: item?.lit === true && item?.illuminated_by && typeof item.illuminated_by === "object"
          ? { nickname: String(item.illuminated_by.nickname || "Participante").slice(0, 100),
            avatar: /^https?:\/\//i.test(String(item.illuminated_by.avatar || ""))
              ? String(item.illuminated_by.avatar).slice(0, 500) : "" }
          : null,
      };
    }).filter(item => item.gift_id) : [];
    const sponsorHistory = Array.isArray(raw.sponsor_history) ? raw.sponsor_history.slice(0, MAX_GIFTS).map(item => ({
      gift_id: String(item?.gift_id || "").slice(0, 80),
      sponsor_id: String(item?.sponsor_id || "").slice(0, 80),
      nickname: String(item?.nickname || "").slice(0, 100),
      avatar: /^https?:\/\//i.test(String(item?.avatar || "")) ? String(item.avatar).slice(0, 500) : "",
    })).filter(item => item.gift_id && item.sponsor_id && item.sponsor_id !== "0" && item.nickname) : [];
    const illuminated = gifts.filter(item => item.lit).length;
    return {
      room_id: String(raw.room_id || "").slice(0, 128),
      cycle_id: String(raw.cycle_id || "unknown").slice(0, 100),
      period: Math.max(0, Math.floor(Number(raw.period) || 0)),
      end_time_in_ms: Math.max(0, Math.floor(Number(raw.end_time_in_ms) || 0)),
      total: gifts.length,
      illuminated,
      remaining: Math.max(0, gifts.length - illuminated),
      progress: gifts.length ? Math.round(illuminated * 100 / gifts.length) : 0,
      gifts,
      sponsor_history: sponsorHistory,
      sponsor_history_cycle_id: String(raw.sponsor_history_cycle_id || "unknown").slice(0, 100),
      updated_at: Math.max(0, Math.floor(Number(raw.updated_at) || Date.now())),
    };
  }

  function sponsorHistoryFor(state) {
    const history = new Map();
    for (const item of state?.sponsor_history || []) {
      history.set(`${item.gift_id}:${item.sponsor_id}`, item);
    }
    for (const gift of state?.gifts || []) {
      if (!gift.lit || !gift.sponsor_id || gift.sponsor_id === "0" || !gift.illuminated_by?.nickname) continue;
      const item = { gift_id: gift.gift_id, sponsor_id: gift.sponsor_id,
        nickname: gift.illuminated_by.nickname, avatar: gift.illuminated_by.avatar || "" };
      history.set(`${item.gift_id}:${item.sponsor_id}`, item);
    }
    return [...history.values()].slice(-MAX_GIFTS);
  }

  function snapshot(tenant) {
    let state = tenant?.giftGalleryState;
    if (!state && tenant) {
      state = normalizeState(db.getGiftGalleryState(tenant.id));
      if (state) tenant.giftGalleryState = state;
    }
    const roomMatches = !!state && (!tenant?.currentRoomId || String(state.room_id) === String(tenant.currentRoomId));
    const status = !tenant?.sessionStarted ? "waiting_live" : !state || !state.gifts.length || !roomMatches ? "synchronizing" : "connected";
    // A persistent snapshot may outlive the TikTok room/account that created it.
    // Never let an overlay render that previous room while the new gallery syncs.
    return { state: state && roomMatches ? normalizeState(state) : null,
      settings: db.getGiftGallerySettings(tenant?.id), status };
  }

  function onLiveSessionStart(tenant, roomId, newLive = false) {
    const rid = String(roomId || "").trim().slice(0, 128);
    if (!tenant || !rid) return null;
    const previous = normalizeState(tenant.giftGalleryState || db.getGiftGalleryState(tenant.id));
    if (!previous || (previous.room_id === rid && !newLive)) return null;
    const reset = normalizeState({ room_id: rid, cycle_id: "unknown", gifts: [],
      sponsor_history: previous.room_id === rid ? sponsorHistoryFor(previous) : [],
      sponsor_history_cycle_id: previous.room_id === rid ? previous.cycle_id : "unknown", updated_at: Date.now() });
    tenant.giftGalleryState = reset;
    db.saveGiftGalleryState(tenant.id, reset);
    return { state: reset, previous_room_id: previous.room_id, cause: previous.room_id === rid ? "new_live" : "room_changed" };
  }

  function applyUpdate(tenant, message = {}) {
    const roomId = String(message.room_id || "").slice(0, 128);
    if (!tenant || !roomId || (tenant.currentRoomId && roomId !== String(tenant.currentRoomId)))
      return { accepted: false, reason: "room_mismatch" };
    const items = Array.isArray(message.gifts) ? message.gifts.slice(0, MAX_GIFTS) : [];
    if (!items.length) return { accepted: false, reason: "empty_gallery" };
    const period = Math.max(0, Math.floor(Number(message.period) || 0));
    const endTime = Math.max(0, Math.floor(Number(message.end_time_in_ms) || 0));
    const cycleId = period || endTime ? `${period}:${endTime}` : "unknown";
    const previous = normalizeState(tenant.giftGalleryState || db.getGiftGalleryState(tenant.id));
    const sameSession = !!previous && cycleId !== "unknown" && previous.room_id === roomId && previous.cycle_id === cycleId;
    const previousById = new Map((previous?.gifts || []).map(gift => [gift.gift_id, gift]));
    const historyCycleId = previous?.sponsor_history_cycle_id !== "unknown"
      ? previous?.sponsor_history_cycle_id : previous?.cycle_id;
    const sponsorHistory = new Map((previous?.room_id === roomId && cycleId !== "unknown" && historyCycleId === cycleId
      ? sponsorHistoryFor(previous) : []).map(item => [`${item.gift_id}:${item.sponsor_id}`, item]));
    const normalizedItems = [];
    const seen = new Set();
    for (const item of items) {
      const giftId = String(item?.gift_id || "").slice(0, 80);
      if (!giftId || seen.has(giftId)) continue;
      seen.add(giftId);
      const sponsorId = String(item.sponsor_id || "").slice(0, 80);
      const author = item.author && typeof item.author === "object" && sponsorId &&
        String(item.author.user_id || "") === sponsorId && String(sponsorId) !== "0"
        ? { user_id: sponsorId, nickname: String(item.author.nickname || "Participante").slice(0, 100),
          avatar: /^https?:\/\//i.test(String(item.author.avatar || "")) ? String(item.author.avatar).slice(0, 500) : "" } : null;
      const catalog = catalogGift(giftId);
      const image = localGiftImage(catalog.icon_local);
      const prior = previousById.get(giftId);
      const lit = !!sponsorId && sponsorId !== "0";
      const knownSponsor = (sameSession && lit && prior?.lit && prior.sponsor_id === sponsorId && prior.illuminated_by)
        || sponsorHistory.get(`${giftId}:${sponsorId}`);
      const illuminatedBy = author || knownSponsor || null;
      normalizedItems.push({ gift_id: giftId, name: String(catalog.name_pt || catalog.name || `Presente ${giftId}`).slice(0, 100),
        image, diamonds: Math.max(0, Number(catalog.diamond_count) || 0),
        goal_count: Math.max(0, Math.floor(Number(item.goal_count) || 0)), lit, sponsor_id: sponsorId,
        illuminated_by: illuminatedBy ? { nickname: illuminatedBy.nickname, avatar: illuminatedBy.avatar } : null });
    }
    if (!normalizedItems.length) return { accepted: false, reason: "empty_gallery" };
    const nextSponsorHistory = new Map(sponsorHistory);
    for (const gift of normalizedItems) {
      if (!gift.lit || !gift.sponsor_id || gift.sponsor_id === "0" || !gift.illuminated_by?.nickname) continue;
      const item = { gift_id: gift.gift_id, sponsor_id: gift.sponsor_id,
        nickname: gift.illuminated_by.nickname, avatar: gift.illuminated_by.avatar || "" };
      nextSponsorHistory.set(`${item.gift_id}:${item.sponsor_id}`, item);
    }
    const next = normalizeState({ room_id: roomId, cycle_id: cycleId, period, end_time_in_ms: endTime,
      gifts: normalizedItems, sponsor_history: [...nextSponsorHistory.values()].slice(-MAX_GIFTS),
      sponsor_history_cycle_id: cycleId, updated_at: Date.now() });
    const oldById = new Map((previous?.gifts || []).map(gift => [gift.gift_id, gift]));
    const transitions = [];
    if (sameSession) {
      for (const gift of next.gifts) {
        const old = oldById.get(gift.gift_id);
        const author = gift.illuminated_by;
        if (old && !old.lit && gift.lit) transitions.push({
          type: "gift_gallery_illuminated", event_id: crypto.randomUUID(), trace_id: String(message.trace_id || "").slice(0, 100),
          room_id: roomId, cycle_id: cycleId, gift_id: gift.gift_id, gift_name: gift.name,
          nickname: author?.nickname || "Participante", avatar: author?.avatar || "",
          illuminated: next.illuminated, total: next.total, completed: false,
        });
      }
      if (next.remaining === 0 && transitions.length) transitions[transitions.length - 1].completed = true;
    }
    const changed = !previous || previous.room_id !== next.room_id || previous.cycle_id !== next.cycle_id ||
      JSON.stringify(previous.gifts) !== JSON.stringify(next.gifts);
    if (changed) {
      tenant.giftGalleryState = next;
      db.saveGiftGalleryState(tenant.id, next);
    }
    return { accepted: true, changed, cycle_changed: !sameSession, state: changed ? next : previous,
      transitions, trace_id: String(message.trace_id || "").slice(0, 100) };
  }

  return { snapshot, applyUpdate, onLiveSessionStart };
}

module.exports = { createGiftGalleryService };
