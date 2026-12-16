"use strict";

// Database-backed overlay layout operations. The root db module owns SQLite and DDL.
module.exports = function createOverlaysLayoutDb(db) {
  // Opções validadas (sem CSS arbitrário). Aditivas ao contrato x/y/scale/count.
  const LIKES_OVERLAY_OPTIONS = Object.freeze({
    photo_position: ["left", "right", "top", "bottom"],
    shadow: ["none", "soft", "medium", "strong"],
    animation: ["float", "rise", "pop", "sway"],
    heart_colors_max: 5,
  });
  const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;
  const DEFAULT_LIKES_OVERLAY_LAYOUT = Object.freeze({
    x: 0, y: 0, scale: 1, count: 5,
    photo_position: "left", font_color: "#ffffff", shadow: "soft",
    animation: "float", heart_colors: ["#ff4d6d"],
  });
  const DEFAULT_PRESENTER_LEVEL_OVERLAY_LAYOUT = Object.freeze({ x: 50, y: 50, scale: 1 });
  const DEFAULT_PRESENTER_LEVEL_V2_OVERLAY_LAYOUT = Object.freeze({ x: 50, y: 50, scale: 1 });
  const DEFAULT_GIFT_RANKING_OVERLAY_LAYOUT = Object.freeze({ x: 0, y: 0, scale: 1, count: 10 });
  const DEFAULT_GIFT_RANKING_VERTICAL_OVERLAY_LAYOUT = Object.freeze({ x: 0, y: 0, scale: 1 });
  const DEFAULT_LIKES_CHRISTMAS_OVERLAY_SETTINGS = Object.freeze({
    enabled: true, snow_enabled: true, count: 4, size: 1, x: 4, y: 12,
    opacity: 1, snow_intensity: 72, gold_threshold: 1000, inactivity_seconds: 5,
  });
  const LIKES_CHRISTMAS_SNOW_SETTINGS_VERSION = 2;

  function normalizeLikesChristmasOverlaySettings(settings, strict = false) {
    const value = (settings && typeof settings === "object" && !Array.isArray(settings)) ? settings : {};
    const booleanValue = (input, fallback, label) => {
      if (input === undefined || input === null) return fallback;
      if (typeof input === "boolean") return input;
      if (strict) throw new Error(`${label} inválido`);
      return fallback;
    };
    const defaults = DEFAULT_LIKES_CHRISTMAS_OVERLAY_SETTINGS;
    return {
      enabled: booleanValue(value.enabled, defaults.enabled, "enabled"),
      snow_enabled: booleanValue(value.snow_enabled, defaults.snow_enabled, "snow_enabled"),
      count: Math.round(pickNumber(value.count, defaults.count, 1, 10, strict, "count")),
      size: pickNumber(value.size, defaults.size, 0.6, 1.8, strict, "size"),
      x: pickNumber(value.x, defaults.x, 0, 100, strict, "x"),
      y: pickNumber(value.y, defaults.y, 0, 100, strict, "y"),
      opacity: pickNumber(value.opacity, defaults.opacity, 0.2, 1, strict, "opacity"),
      snow_intensity: Math.round(pickNumber(value.snow_intensity, defaults.snow_intensity, 0, 120, strict, "snow_intensity")),
      gold_threshold: Math.round(pickNumber(value.gold_threshold, defaults.gold_threshold, 1, 100000, strict, "gold_threshold")),
      inactivity_seconds: pickNumber(value.inactivity_seconds, defaults.inactivity_seconds, 1, 30, strict, "inactivity_seconds"),
    };
  }

  function getLikesChristmasOverlaySettings(tenantId) {
    const row = db.prepare("SELECT likes_christmas_overlay_settings AS settings_json FROM tenant_settings WHERE tenant_id = ?").get(tenantId);
    if (!row || !row.settings_json) return { ...DEFAULT_LIKES_CHRISTMAS_OVERLAY_SETTINGS };
    try {
      const stored = JSON.parse(row.settings_json);
      const storedVersion = Number(stored.likes_christmas_snow_version);
      if (!Number.isFinite(storedVersion) || storedVersion < LIKES_CHRISTMAS_SNOW_SETTINGS_VERSION) {
        const previousMax = 42;
        const oldCount = Math.max(0, Math.min(previousMax,
          Number.isFinite(Number(stored.snow_intensity)) ? Number(stored.snow_intensity) : previousMax));
        stored.snow_intensity = Math.round(oldCount * 120 / previousMax);
        stored.likes_christmas_snow_version = LIKES_CHRISTMAS_SNOW_SETTINGS_VERSION;
        db.prepare("UPDATE tenant_settings SET likes_christmas_overlay_settings = ? WHERE tenant_id = ?")
          .run(JSON.stringify(stored), tenantId);
      }
      return normalizeLikesChristmasOverlaySettings(stored);
    } catch {}
    return { ...DEFAULT_LIKES_CHRISTMAS_OVERLAY_SETTINGS };
  }

  function saveLikesChristmasOverlaySettings(tenantId, settings) {
    const normalized = normalizeLikesChristmasOverlaySettings(settings, true);
    db.prepare(`
      INSERT INTO tenant_settings (tenant_id, likes_christmas_overlay_settings) VALUES (?, ?)
      ON CONFLICT(tenant_id) DO UPDATE SET likes_christmas_overlay_settings=excluded.likes_christmas_overlay_settings
    `).run(tenantId, JSON.stringify({ ...normalized, likes_christmas_snow_version: LIKES_CHRISTMAS_SNOW_SETTINGS_VERSION }));
    return normalized;
  }

  function normalizeGiftRankingOverlayLayout(layout, strict = false) {
    const value = (layout && typeof layout === "object" && !Array.isArray(layout)) ? layout : {};
    const defaults = DEFAULT_GIFT_RANKING_OVERLAY_LAYOUT;
    return {
      x: pickNumber(value.x, defaults.x, 0, 100, strict, "x"),
      y: pickNumber(value.y, defaults.y, 0, 100, strict, "y"),
      scale: pickNumber(value.scale, defaults.scale, 0.5, 2, strict, "scale"),
      count: Math.round(pickNumber(value.count, defaults.count, 1, 10, strict, "count")),
    };
  }

  function getGiftRankingOverlayLayout(tenantId) {
    const row = db.prepare("SELECT gift_ranking_overlay_layout AS layout_json FROM tenant_settings WHERE tenant_id = ?").get(tenantId);
    if (!row || !row.layout_json) return { ...DEFAULT_GIFT_RANKING_OVERLAY_LAYOUT };
    try { return normalizeGiftRankingOverlayLayout(JSON.parse(row.layout_json)); } catch {}
    return { ...DEFAULT_GIFT_RANKING_OVERLAY_LAYOUT };
  }

  function hasGiftRankingOverlayLayout(tenantId) {
    const row = db.prepare("SELECT gift_ranking_overlay_layout AS layout_json FROM tenant_settings WHERE tenant_id = ?").get(tenantId);
    return Boolean(row && row.layout_json);
  }

  function saveGiftRankingOverlayLayout(tenantId, layout) {
    const normalized = normalizeGiftRankingOverlayLayout(layout, true);
    db.prepare(`
      INSERT INTO tenant_settings (tenant_id, gift_ranking_overlay_layout) VALUES (?, ?)
      ON CONFLICT(tenant_id) DO UPDATE SET gift_ranking_overlay_layout=excluded.gift_ranking_overlay_layout
    `).run(tenantId, JSON.stringify(normalized));
    return normalized;
  }

  function normalizeGiftRankingVerticalOverlayLayout(layout, strict = false) {
    const value = (layout && typeof layout === "object" && !Array.isArray(layout)) ? layout : {};
    const defaults = DEFAULT_GIFT_RANKING_VERTICAL_OVERLAY_LAYOUT;
    return {
      x: pickNumber(value.x, defaults.x, 0, 100, strict, "x"),
      y: pickNumber(value.y, defaults.y, 0, 100, strict, "y"),
      scale: pickNumber(value.scale, defaults.scale, 0.5, 2, strict, "scale"),
    };
  }

  function getGiftRankingVerticalOverlayLayout(tenantId) {
    const row = db.prepare("SELECT gift_ranking_vertical_overlay_layout AS layout_json FROM tenant_settings WHERE tenant_id = ?").get(tenantId);
    if (!row || !row.layout_json) return { ...DEFAULT_GIFT_RANKING_VERTICAL_OVERLAY_LAYOUT };
    try { return normalizeGiftRankingVerticalOverlayLayout(JSON.parse(row.layout_json)); } catch {}
    return { ...DEFAULT_GIFT_RANKING_VERTICAL_OVERLAY_LAYOUT };
  }

  function hasGiftRankingVerticalOverlayLayout(tenantId) {
    const row = db.prepare("SELECT gift_ranking_vertical_overlay_layout AS layout_json FROM tenant_settings WHERE tenant_id = ?").get(tenantId);
    return Boolean(row && row.layout_json);
  }

  function saveGiftRankingVerticalOverlayLayout(tenantId, layout) {
    const normalized = normalizeGiftRankingVerticalOverlayLayout(layout, true);
    db.prepare(`
      INSERT INTO tenant_settings (tenant_id, gift_ranking_vertical_overlay_layout) VALUES (?, ?)
      ON CONFLICT(tenant_id) DO UPDATE SET gift_ranking_vertical_overlay_layout=excluded.gift_ranking_vertical_overlay_layout
    `).run(tenantId, JSON.stringify(normalized));
    return normalized;
  }

  function normalizePresenterLevelOverlayLayout(layout, strict = false) {
    const value = (layout && typeof layout === "object" && !Array.isArray(layout)) ? layout : {};
    const defaults = DEFAULT_PRESENTER_LEVEL_OVERLAY_LAYOUT;
    return {
      x: pickNumber(value.x, defaults.x, 0, 100, strict, "x"),
      y: pickNumber(value.y, defaults.y, 0, 100, strict, "y"),
      scale: pickNumber(value.scale, defaults.scale, 0.5, 2, strict, "scale"),
    };
  }

  function getPresenterLevelOverlayLayout(tenantId) {
    const row = db.prepare("SELECT presenter_level_overlay_layout AS layout_json FROM tenant_settings WHERE tenant_id = ?").get(tenantId);
    if (!row || !row.layout_json) return { ...DEFAULT_PRESENTER_LEVEL_OVERLAY_LAYOUT };
    try { return normalizePresenterLevelOverlayLayout(JSON.parse(row.layout_json)); } catch {}
    return { ...DEFAULT_PRESENTER_LEVEL_OVERLAY_LAYOUT };
  }

  function savePresenterLevelOverlayLayout(tenantId, layout) {
    const normalized = normalizePresenterLevelOverlayLayout(layout, true);
    db.prepare(`
      INSERT INTO tenant_settings (tenant_id, presenter_level_overlay_layout) VALUES (?, ?)
      ON CONFLICT(tenant_id) DO UPDATE SET presenter_level_overlay_layout=excluded.presenter_level_overlay_layout
    `).run(tenantId, JSON.stringify(normalized));
    return normalized;
  }

  function getPresenterLevelV2OverlayLayout(tenantId) {
    const row = db.prepare("SELECT presenter_level_v2_overlay_layout AS layout_json FROM tenant_settings WHERE tenant_id = ?").get(tenantId);
    if (!row || !row.layout_json) return { ...DEFAULT_PRESENTER_LEVEL_V2_OVERLAY_LAYOUT };
    try { return normalizePresenterLevelOverlayLayout(JSON.parse(row.layout_json)); } catch {}
    return { ...DEFAULT_PRESENTER_LEVEL_V2_OVERLAY_LAYOUT };
  }

  function savePresenterLevelV2OverlayLayout(tenantId, layout) {
    const normalized = normalizePresenterLevelOverlayLayout(layout, true);
    db.prepare(`
      INSERT INTO tenant_settings (tenant_id, presenter_level_v2_overlay_layout) VALUES (?, ?)
      ON CONFLICT(tenant_id) DO UPDATE SET presenter_level_v2_overlay_layout=excluded.presenter_level_v2_overlay_layout
    `).run(tenantId, JSON.stringify(normalized));
    return normalized;
  }

  function likesOverlayLayoutColumn(version) {
    if (version === "v2") return "likes_overlay_v2_layout";
    if (version === "v3") return "likes_overlay_layout";
    throw new RangeError("Unsupported likes overlay version");
  }

  function isHexColor(v) {
    return typeof v === "string" && HEX_COLOR_RE.test(v);
  }

  function pickNumber(value, def, min, max, strict, label) {
    if (value === undefined || value === null) return def;
    const n = Number(value);
    if (!Number.isFinite(n) || n < min || n > max) {
      if (strict) throw new Error(`${label} fora do intervalo permitido`);
      return def;
    }
    return n;
  }

  function pickEnum(value, allowed, def, strict, label) {
    if (value === undefined || value === null) return def;
    if (allowed.includes(value)) return value;
    if (strict) throw new Error(`${label} inválido`);
    return def;
  }

  function pickColor(value, def, strict, label) {
    if (value === undefined || value === null) return def;
    if (isHexColor(value)) return value;
    if (strict) throw new Error(`${label} deve ser hexadecimal #rrggbb`);
    return def;
  }

  function pickColors(value, def, strict) {
    if (value === undefined || value === null) return [...def];
    if (!Array.isArray(value)) {
      if (strict) throw new Error("heart_colors deve ser uma lista");
      return [...def];
    }
    const valid = value.filter(isHexColor).slice(0, LIKES_OVERLAY_OPTIONS.heart_colors_max);
    if (!valid.length) {
      if (strict) throw new Error("heart_colors inválido");
      return [...def];
    }
    if (strict && valid.length !== value.length) throw new Error("heart_colors contém cores inválidas");
    return valid;
  }

  // Valida/normaliza o layout. Campos ausentes recebem default (compatibilidade);
  // com `strict = true` (POST) valores inválidos lançam erro (resposta 400).
  function normalizeLikesOverlayLayout(layout, strict = false) {
    const l = (layout && typeof layout === "object" && !Array.isArray(layout)) ? layout : {};
    const D = DEFAULT_LIKES_OVERLAY_LAYOUT;
    return {
      x: pickNumber(l.x, D.x, 0, 100, strict, "x"),
      y: pickNumber(l.y, D.y, 0, 100, strict, "y"),
      scale: pickNumber(l.scale, D.scale, 0.5, 2, strict, "scale"),
      count: Math.round(pickNumber(l.count, D.count, 1, 10, strict, "count")),
      photo_position: pickEnum(l.photo_position, LIKES_OVERLAY_OPTIONS.photo_position, D.photo_position, strict, "photo_position"),
      font_color: pickColor(l.font_color, D.font_color, strict, "font_color"),
      shadow: pickEnum(l.shadow, LIKES_OVERLAY_OPTIONS.shadow, D.shadow, strict, "shadow"),
      animation: pickEnum(l.animation, LIKES_OVERLAY_OPTIONS.animation, D.animation, strict, "animation"),
      heart_colors: pickColors(l.heart_colors, D.heart_colors, strict),
    };
  }

  function defaultLikesOverlayLayout() {
    return normalizeLikesOverlayLayout({}, false);
  }

  function getLikesOverlayLayout(tenantId, version = "v3") {
    const column = likesOverlayLayoutColumn(version);
    const row = db.prepare(`SELECT ${column} AS layout_json FROM tenant_settings WHERE tenant_id = ?`).get(tenantId);
    if (!row || !row.layout_json) return defaultLikesOverlayLayout();
    try {
      return normalizeLikesOverlayLayout(JSON.parse(row.layout_json), false);
    } catch {}
    return defaultLikesOverlayLayout();
  }

  function saveLikesOverlayLayout(tenantId, version, layout) {
    const column = likesOverlayLayoutColumn(version);
    const normalized = normalizeLikesOverlayLayout(layout, true);
    db.prepare(`
      INSERT INTO tenant_settings (tenant_id, ${column}) VALUES (?, ?)
      ON CONFLICT(tenant_id) DO UPDATE SET ${column}=excluded.${column}
    `).run(tenantId, JSON.stringify(normalized));
    return normalized;
  }

  return {
    LIKES_OVERLAY_OPTIONS,
    DEFAULT_LIKES_OVERLAY_LAYOUT,
    DEFAULT_PRESENTER_LEVEL_OVERLAY_LAYOUT,
    DEFAULT_GIFT_RANKING_OVERLAY_LAYOUT,
    DEFAULT_GIFT_RANKING_VERTICAL_OVERLAY_LAYOUT,
    normalizeGiftRankingOverlayLayout,
    getGiftRankingOverlayLayout,
    hasGiftRankingOverlayLayout,
    saveGiftRankingOverlayLayout,
    normalizeGiftRankingVerticalOverlayLayout,
    getGiftRankingVerticalOverlayLayout,
    hasGiftRankingVerticalOverlayLayout,
    saveGiftRankingVerticalOverlayLayout,
    getPresenterLevelOverlayLayout,
    savePresenterLevelOverlayLayout,
    DEFAULT_PRESENTER_LEVEL_V2_OVERLAY_LAYOUT,
    getPresenterLevelV2OverlayLayout,
    savePresenterLevelV2OverlayLayout,
    getLikesOverlayLayout,
    saveLikesOverlayLayout,
    DEFAULT_LIKES_CHRISTMAS_OVERLAY_SETTINGS,
    normalizeLikesChristmasOverlaySettings,
    getLikesChristmasOverlaySettings,
    saveLikesChristmasOverlaySettings,
  };
};
