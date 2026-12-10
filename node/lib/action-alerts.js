function positiveLevel(value) {
  const level = Number(value);
  return Number.isFinite(level) && level > 0 ? Math.floor(level) : 0;
}

function resolveAxisLevel(eventLevel, liveLevel, globalLevel) {
  const current = positiveLevel(eventLevel);
  if (current) return { level: current, source: "event" };
  const live = positiveLevel(liveLevel);
  if (live) return { level: live, source: "live" };
  const known = positiveLevel(globalLevel);
  if (known) return { level: known, source: "global" };
  return { level: 0, source: "missing" };
}

function enrichGifterJoinAlert(db, tenant, event) {
  if (!event || event.action !== "gifter_join") return event;
  const userId = String(event.user_id || "").trim();
  if (!userId) return { ...event, level_source: "missing_user_id" };

  const roomId = String(event.room_id || tenant?.currentRoomId || "").trim();
  let live = null;
  let global = null;
  try {
    if (roomId) live = db.getLiveViewerLevel(tenant.id, roomId, userId);
  } catch {}
  try {
    global = db.getViewerLevel(tenant.id, userId);
  } catch {}

  const gifter = resolveAxisLevel(event.gifter_level, live?.gifter_level, global?.gifter_level);
  const community = resolveAxisLevel(event.fan_club_level, live?.fan_club_level, global?.fan_club_level);
  const sources = new Set([gifter.source, community.source].filter((source) => source !== "missing"));
  const levelSource = sources.size === 0 ? "missing" : sources.size === 1 ? [...sources][0] : "mixed";
  const { user_id: _userId, ...publicEvent } = event;

  return {
    ...publicEvent,
    room_id: roomId,
    gifter_level: gifter.level,
    fan_club_level: community.level,
    level_source: levelSource,
  };
}

module.exports = { enrichGifterJoinAlert };
