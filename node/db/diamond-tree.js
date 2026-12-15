"use strict";

// Configuração por streamer e estado da árvore da live atual.
module.exports = function createDiamondTreeDb(db) {
  function parseJson(value, fallback) {
    try { return JSON.parse(String(value || "")); } catch { return fallback; }
  }

  function getDiamondTreeSettings(tenantId) {
    const row = db.prepare("SELECT diamonds_per_light, sleigh_min_diamonds FROM diamond_tree_state WHERE tenant_id = ?").get(tenantId);
    return {
      diamonds_per_light: Math.max(1, Number(row?.diamonds_per_light) || 500),
      sleigh_min_diamonds: Math.max(1, Number(row?.sleigh_min_diamonds) || 500),
    };
  }

  function saveDiamondTreeSettings(tenantId, diamondsPerLight, sleighMinDiamonds = 500, now = Date.now()) {
    const value = Math.max(1, Math.min(1000000, Math.floor(Number(diamondsPerLight) || 500)));
    const sleighMinimum = Math.max(1, Math.min(1000000, Math.floor(Number(sleighMinDiamonds) || 500)));
    db.prepare(`INSERT INTO diamond_tree_state (tenant_id, diamonds_per_light, sleigh_min_diamonds, updated_at)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(tenant_id) DO UPDATE SET diamonds_per_light = excluded.diamonds_per_light,
        sleigh_min_diamonds = excluded.sleigh_min_diamonds,
        updated_at = excluded.updated_at`).run(tenantId, value, sleighMinimum, now);
    return getDiamondTreeSettings(tenantId);
  }

  function getDiamondTreeLiveState(tenantId) {
    const row = db.prepare(`SELECT room_id, total_diamonds, gifts_json, event_ids_json, updated_at
      FROM diamond_tree_state WHERE tenant_id = ?`).get(tenantId);
    if (!row) return null;
    const gifts = parseJson(row.gifts_json, []);
    const eventIds = parseJson(row.event_ids_json, []);
    return {
      room_id: String(row.room_id || ""),
      total_diamonds: Math.max(0, Number(row.total_diamonds) || 0),
      gifts: Array.isArray(gifts) ? gifts : [],
      event_ids: Array.isArray(eventIds) ? eventIds : [],
      updated_at: Number(row.updated_at) || 0,
    };
  }

  function saveDiamondTreeLiveState(tenantId, state = {}, now = Date.now()) {
    const roomId = String(state.room_id || "").slice(0, 128);
    const total = Math.max(0, Math.floor(Number(state.total_diamonds) || 0));
    const gifts = Array.isArray(state.gifts) ? state.gifts.slice(0, 500) : [];
    const eventIds = Array.isArray(state.event_ids) ? state.event_ids.slice(-1500) : [];
    db.prepare(`INSERT INTO diamond_tree_state
        (tenant_id, diamonds_per_light, room_id, total_diamonds, gifts_json, event_ids_json, updated_at)
      VALUES (?, 500, ?, ?, ?, ?, ?)
      ON CONFLICT(tenant_id) DO UPDATE SET room_id = excluded.room_id,
        total_diamonds = excluded.total_diamonds, gifts_json = excluded.gifts_json,
        event_ids_json = excluded.event_ids_json, updated_at = excluded.updated_at`)
      .run(tenantId, roomId, total, JSON.stringify(gifts), JSON.stringify(eventIds), now);
    return getDiamondTreeLiveState(tenantId);
  }

  return { getDiamondTreeSettings, saveDiamondTreeSettings, getDiamondTreeLiveState, saveDiamondTreeLiveState };
};
