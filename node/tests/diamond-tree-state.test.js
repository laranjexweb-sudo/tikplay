"use strict";

const assert = require("node:assert/strict");
const { createDiamondTreeService } = require("../lib/diamond-tree");

const savedState = {
  room_id: "room-last-live",
  total_diamonds: 3250,
  gifts: [{ key: "gift-1", gift_id: "1", name: "Rose", emoji: "🌹", image: "/gift-images/1.webp", user: "viewer", diamonds: 1, quantity: 4, slot: 0 }],
  event_ids: ["event-1"],
  updated_at: 123,
};
let persisted = structuredClone(savedState);
const db = {
  getDiamondTreeSettings: () => ({ diamonds_per_light: 500, sleigh_min_diamonds: 500 }),
  getDiamondTreeLiveState: () => structuredClone(persisted),
  saveDiamondTreeLiveState: (_tenantId, state) => {
    persisted = structuredClone(state);
    return structuredClone(persisted);
  },
};
const tree = createDiamondTreeService(db);
const tenant = { id: 7, sessionStarted: false };

const afterRestart = tree.snapshot(tenant);
assert.equal(afterRestart.state.room_id, savedState.room_id);
assert.equal(afterRestart.state.total_diamonds, savedState.total_diamonds);
assert.equal(afterRestart.state.gifts[0].image, savedState.gifts[0].image);

const sameLive = tree.onLiveSessionStart(tenant, { room_id: savedState.room_id });
assert.equal(sameLive.reset, false);
assert.equal(sameLive.state.total_diamonds, savedState.total_diamonds);

const newLive = tree.onLiveSessionStart(tenant, { room_id: "room-new-live" });
assert.equal(newLive.reset, true);
assert.equal(newLive.state.total_diamonds, 0);
assert.equal(newLive.state.gifts.length, 0);

console.log("PASS restores the saved Christmas tree before session resume and resets only for a confirmed new room");
