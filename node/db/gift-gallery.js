"use strict";

const DEFAULT_SETTINGS = Object.freeze({
  visual_theme: "orbita",
  display_mode: "normal",
  enabled: true,
  gifts_per_page: 5,
  rotation_seconds: 6.5,
  compact_rotation_seconds: 4,
  compact_scale: 85,
  compact_show_remaining: true,
  compact_show_progress: true,
  celebration_seconds: 3,
  finale_seconds: 5.1,
  show_names: true,
  show_meter: true,
  show_participant_photo: true,
  celebration_enabled: true,
  finale_enabled: true,
  particles_enabled: true,
  show_diamonds: false,
  hide_after_complete: false,
});

function normalizeSettings(raw = {}) {
  const input = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  const integer = (key, min, max, fallback) => Math.max(min, Math.min(max, Math.floor(Number(input[key]) || fallback)));
  const decimal = (key, min, max, fallback) => Math.max(min, Math.min(max, Number(input[key]) || fallback));
  return {
    visual_theme: ["orbita", "geek_hud", "geek_arcade"].includes(String(input.visual_theme || ""))
      ? String(input.visual_theme) : DEFAULT_SETTINGS.visual_theme,
    display_mode: ["normal", "compact"].includes(String(input.display_mode || ""))
      ? String(input.display_mode) : DEFAULT_SETTINGS.display_mode,
    enabled: input.enabled !== false,
    gifts_per_page: integer("gifts_per_page", 1, 5, DEFAULT_SETTINGS.gifts_per_page),
    rotation_seconds: decimal("rotation_seconds", 3, 30, DEFAULT_SETTINGS.rotation_seconds),
    compact_rotation_seconds: decimal("compact_rotation_seconds", 2, 30, DEFAULT_SETTINGS.compact_rotation_seconds),
    compact_scale: integer("compact_scale", 50, 100, DEFAULT_SETTINGS.compact_scale),
    compact_show_remaining: input.compact_show_remaining !== false,
    compact_show_progress: input.compact_show_progress !== false,
    celebration_seconds: decimal("celebration_seconds", 1, 8, DEFAULT_SETTINGS.celebration_seconds),
    finale_seconds: decimal("finale_seconds", 2, 12, DEFAULT_SETTINGS.finale_seconds),
    show_names: input.show_names !== false,
    show_meter: input.show_meter !== false,
    show_participant_photo: input.show_participant_photo !== false,
    celebration_enabled: input.celebration_enabled !== false,
    finale_enabled: input.finale_enabled !== false,
    particles_enabled: input.particles_enabled !== false,
    show_diamonds: input.show_diamonds === true,
    hide_after_complete: input.hide_after_complete === true,
  };
}

module.exports = function createGiftGalleryDb(db) {
  function getGiftGallerySettings(tenantId) {
    const row = db.prepare("SELECT settings_json FROM gift_gallery_state WHERE tenant_id = ?").get(tenantId);
    try { return normalizeSettings(JSON.parse(String(row?.settings_json || "{}"))); }
    catch { return normalizeSettings(); }
  }

  function saveGiftGallerySettings(tenantId, raw = {}, now = Date.now()) {
    const settings = normalizeSettings(raw);
    db.prepare(`INSERT INTO gift_gallery_state (tenant_id, settings_json, state_json, updated_at)
      VALUES (?, ?, '{}', ?)
      ON CONFLICT(tenant_id) DO UPDATE SET settings_json = excluded.settings_json, updated_at = excluded.updated_at`)
      .run(tenantId, JSON.stringify(settings), now);
    return settings;
  }

  function getGiftGalleryState(tenantId) {
    const row = db.prepare("SELECT state_json FROM gift_gallery_state WHERE tenant_id = ?").get(tenantId);
    if (!row) return null;
    try {
      const value = JSON.parse(String(row.state_json || "{}"));
      return value && typeof value === "object" && !Array.isArray(value) ? value : null;
    } catch { return null; }
  }

  function saveGiftGalleryState(tenantId, state = {}, now = Date.now()) {
    const clean = JSON.stringify(state);
    db.prepare(`INSERT INTO gift_gallery_state (tenant_id, settings_json, state_json, updated_at)
      VALUES (?, '{}', ?, ?)
      ON CONFLICT(tenant_id) DO UPDATE SET state_json = excluded.state_json, updated_at = excluded.updated_at`)
      .run(tenantId, clean, now);
  }

  return { getGiftGallerySettings, saveGiftGallerySettings, getGiftGalleryState, saveGiftGalleryState };
};
