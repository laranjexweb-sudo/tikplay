const assert = require("node:assert/strict");
const { enrichGifterJoinAlert } = require("../lib/action-alerts");

const levels = {
  live: { gifter_level: 25, fan_club_level: 0 },
  global: { gifter_level: 20, fan_club_level: 27 },
};
const db = {
  getLiveViewerLevel: (_tenantId, roomId, userId) => {
    assert.equal(roomId, "room-1");
    assert.equal(userId, "uid-1");
    return levels.live;
  },
  getViewerLevel: (_tenantId, userId) => {
    assert.equal(userId, "uid-1");
    return levels.global;
  },
};
const tenant = { id: 42, currentRoomId: "room-1" };

const fallback = enrichGifterJoinAlert(db, tenant, {
  type: "action_alert_event", action: "gifter_join", user_id: "uid-1",
  gifter_level: 0, fan_club_level: 0,
});
assert.equal(fallback.gifter_level, 25);
assert.equal(fallback.fan_club_level, 27);
assert.equal(fallback.level_source, "mixed");
assert.equal("user_id" in fallback, false);

const currentEvent = enrichGifterJoinAlert(db, tenant, {
  action: "gifter_join", user_id: "uid-1", gifter_level: 29, fan_club_level: 0,
});
assert.equal(currentEvent.gifter_level, 29, "o nível válido do evento tem prioridade sobre o fallback");

const otherAction = { action: "follow", user_id: "uid-1" };
assert.equal(enrichGifterJoinAlert(db, tenant, otherAction), otherAction);

console.log("action-alerts: OK");
