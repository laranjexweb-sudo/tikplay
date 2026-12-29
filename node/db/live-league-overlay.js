"use strict";

const { DEFAULT_LIVE_LEAGUE_SETTINGS, normalizeLiveLeagueSettings, validateLiveLeagueSettings,
  normalizeLiveLeagueUpdate } = require("../lib/live-league-overlay-settings");

module.exports = function createLiveLeagueOverlayDb(db) {
  function getLiveLeagueOverlaySettings(tenantId) {
    const row = db.prepare("SELECT settings_json, updated_at FROM live_league_overlay_settings WHERE tenant_id = ?").get(tenantId);
    if (!row) return { ...DEFAULT_LIVE_LEAGUE_SETTINGS };
    try { return normalizeLiveLeagueSettings(JSON.parse(String(row.settings_json || "{}")), row.updated_at); }
    catch { return { ...DEFAULT_LIVE_LEAGUE_SETTINGS }; }
  }

  function saveLiveLeagueOverlaySettings(tenantId, raw = {}, now = Date.now()) {
    const settings = validateLiveLeagueSettings(raw);
    db.prepare(`INSERT INTO live_league_overlay_settings (tenant_id, settings_json, updated_at)
      VALUES (?, ?, ?)
      ON CONFLICT(tenant_id) DO UPDATE SET settings_json = excluded.settings_json, updated_at = excluded.updated_at`)
      .run(tenantId, JSON.stringify(settings), now);
    return normalizeLiveLeagueSettings(settings, now);
  }

  function clearLiveLeagueOverlaySettings(tenantId, now = Date.now()) {
    const settings = { ...DEFAULT_LIVE_LEAGUE_SETTINGS, updated_at: now };
    db.prepare(`INSERT INTO live_league_overlay_settings (tenant_id, settings_json, updated_at)
      VALUES (?, ?, ?)
      ON CONFLICT(tenant_id) DO UPDATE SET settings_json = excluded.settings_json, updated_at = excluded.updated_at`)
      .run(tenantId, JSON.stringify(settings), now);
    return settings;
  }

  function saveLiveLeagueOverlayState(tenantId, roomId, raw = {}, now = Date.now()) {
    const state = normalizeLiveLeagueUpdate(raw, roomId, now);
    if (!state) return null;
    db.prepare(`INSERT INTO live_league_overlay_state
      (tenant_id, room_id, state_json, updated_at) VALUES (?, ?, ?, ?)
      ON CONFLICT(tenant_id, room_id) DO UPDATE SET state_json = excluded.state_json,
      updated_at = excluded.updated_at`)
      .run(tenantId, state.room_id, JSON.stringify(state), now);
    return state;
  }

  function getLiveLeagueOverlayState(tenantId, roomId) {
    const room = String(roomId || "").slice(0, 128);
    if (!room) return null;
    const row = db.prepare(`SELECT state_json FROM live_league_overlay_state
      WHERE tenant_id = ? AND room_id = ?`).get(tenantId, room);
    if (!row) return null;
    try {
      const parsed = JSON.parse(String(row.state_json || "{}"));
      return normalizeLiveLeagueUpdate(parsed, room, parsed.updated_at);
    } catch { return null; }
  }

  return { getLiveLeagueOverlaySettings, saveLiveLeagueOverlaySettings, clearLiveLeagueOverlaySettings,
    saveLiveLeagueOverlayState, getLiveLeagueOverlayState };
};
