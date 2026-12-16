// Estado do ranking de likes por room_id, mantido no Node para sobreviver a
// reinicializações do daemon Python durante a mesma live.
function ensureRoomState(tenant, roomId, forceReset = false) {
  const room = String(roomId || "").trim();
  if (!room) return false;
  if (tenant.likesRoomId === room && !forceReset) return false;
  tenant.likesRoomId = room;
  tenant.currentRoomId = room;
  tenant.likesByUser = new Map();
  tenant.likeEventIds = new Set();
  tenant.likesActivityRoomId = room;
  tenant.likesActivityEvents = [];
  tenant.likesActivityEventIds = new Set();
  tenant.likesActivityEventOrder = [];
  tenant.likesStateRestored = false;
  return true;
}

function ensureCollections(tenant) {
  if (!(tenant.likesByUser instanceof Map)) tenant.likesByUser = new Map();
  if (!(tenant.likeEventIds instanceof Set)) tenant.likeEventIds = new Set();
}

function applyLikeActivity(tenant, payload, now = Date.now()) {
  const p = payload || {};
  const roomId = String(p.room_id || tenant.currentRoomId || "").trim();
  if (roomId && tenant.likesActivityRoomId !== roomId) {
    tenant.likesActivityRoomId = roomId;
    tenant.likesActivityEvents = [];
    tenant.likesActivityEventIds = new Set();
    tenant.likesActivityEventOrder = [];
  }
  if (!Array.isArray(tenant.likesActivityEvents)) tenant.likesActivityEvents = [];
  if (!(tenant.likesActivityEventIds instanceof Set)) tenant.likesActivityEventIds = new Set();
  if (!Array.isArray(tenant.likesActivityEventOrder)) tenant.likesActivityEventOrder = [];
  tenant.likesActivityEvents = tenant.likesActivityEvents.filter(event => now - event.ts <= 5000);
  const eventId = String(p.event_id || "").trim();
  if (eventId && tenant.likesActivityEventIds.has(eventId)) return false;
  const count = Math.max(0, Math.floor(Number(p.like_count ?? p.count) || 0));
  if (!count) return false;
  if (eventId) {
    tenant.likesActivityEventIds.add(eventId);
    tenant.likesActivityEventOrder.push(eventId);
    while (tenant.likesActivityEventOrder.length > 5000) {
      tenant.likesActivityEventIds.delete(tenant.likesActivityEventOrder.shift());
    }
  }
  tenant.likesActivityEvents.push({
    ts: now, count, event_id: eventId,
    user_id: String(p.user_id || "").trim(), user: String(p.user || "").trim(),
    nickname: String(p.nickname || p.user || "Visitante").trim(),
    avatar: String(p.avatar || "").trim(),
  });
  if (tenant.likesActivityEvents.length > 4096) tenant.likesActivityEvents.splice(0, tenant.likesActivityEvents.length - 4096);
  return true;
}

function recentLikeActivityBuckets(tenant, now = Date.now()) {
  if (!Array.isArray(tenant?.likesActivityEvents)) return Array(20).fill(0);
  tenant.likesActivityEvents = tenant.likesActivityEvents.filter(event => now - event.ts <= 5000);
  const buckets = Array(20).fill(0);
  for (const event of tenant.likesActivityEvents) {
    const age = Math.max(0, Math.min(4999, now - event.ts));
    buckets[19 - Math.floor(age / 250)] += event.count;
  }
  return buckets;
}

function applyLikeDelta(tenant, payload) {
  const p = payload || {};
  ensureCollections(tenant);
  if (p.room_id) ensureRoomState(tenant, p.room_id);
  const delta = Math.max(0, Math.floor(Number(p.like_count) || 0));
  const user = String(p.user || p.user_id || "").trim();
  if (!delta || !user) return false;
  const userId = String(p.user_id || "").trim();
  const eventId = String(p.event_id || "").trim();
  if (eventId && tenant.likeEventIds.has(eventId)) return false;
  if (eventId) {
    tenant.likeEventIds.add(eventId);
    if (tenant.likeEventIds.size > 2000) tenant.likeEventIds.delete(tenant.likeEventIds.values().next().value);
  }
  const key = userId || user;
  let current = tenant.likesByUser.get(key);
  // Adopt older snapshots keyed by username when the stable TikTok ID arrives.
  if (!current && userId) {
    for (const [oldKey, entry] of tenant.likesByUser) {
      if (!entry.user_id && String(entry.user || "") === user) {
        current = entry;
        tenant.likesByUser.delete(oldKey);
        break;
      }
    }
  }
  current ||= { user, nickname: user, avatar: "", likes: 0 };
  if (userId) current.user_id = userId;
  current.user = user;
  current.likes += delta;
  if (p.nickname) current.nickname = String(p.nickname);
  if (p.avatar) current.avatar = String(p.avatar);
  tenant.likesByUser.set(key, current);
  return true;
}

function ranking(tenant, limit = 10) {
  ensureCollections(tenant);
  return [...tenant.likesByUser.values()]
    .sort((a, b) => b.likes - a.likes || a.user.localeCompare(b.user))
    .slice(0, Math.max(0, Number(limit) || 0));
}

function restoreState(tenant, state) {
  if (!tenant || !state || !String(state.room_id || "").trim()) return false;
  const roomId = String(state.room_id).trim();
  const rankingEntries = Array.isArray(state.ranking) ? state.ranking : [];
  const eventIds = Array.isArray(state.event_ids) ? state.event_ids : [];
  tenant.likesRoomId = roomId;
  tenant.currentRoomId = roomId;
  tenant.likesByUser = new Map();
  for (const entry of rankingEntries) {
    const user = String(entry && entry.user || "").trim();
    const userId = String(entry && entry.user_id || "").trim();
    const likes = Math.max(0, Math.floor(Number(entry && entry.likes) || 0));
    if (!user || !likes) continue;
    tenant.likesByUser.set(userId || user, {
      ...(userId ? { user_id: userId } : {}),
      user,
      nickname: String(entry.nickname || user),
      avatar: String(entry.avatar || ""),
      likes,
    });
  }
  tenant.likeEventIds = new Set(eventIds.map(value => String(value || "")).filter(Boolean).slice(-2000));
  tenant.likesStateRestored = true;
  return true;
}

function serializeState(tenant) {
  ensureCollections(tenant);
  if (!tenant || !String(tenant.likesRoomId || "").trim()) return null;
  return {
    room_id: String(tenant.likesRoomId),
    ranking: [...tenant.likesByUser.values()],
    event_ids: [...tenant.likeEventIds],
  };
}

module.exports = { ensureRoomState, applyLikeDelta, applyLikeActivity, recentLikeActivityBuckets, ranking, restoreState, serializeState };
