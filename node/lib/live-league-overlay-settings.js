"use strict";

const LIVE_LEAGUES = Object.freeze([
  "S", "A1", "A2", "A3", "A4", "A5",
  "B1", "B2", "B3", "B4", "B5",
  "C1", "C2", "C3", "C4", "C5",
  "D1", "D2", "D3", "D4", "D5",
]);

const LEAGUE_BY_CLASS_TYPE = Object.freeze({
  100: "D5", 200: "D4", 300: "D3", 400: "D2", 500: "D1",
  600: "C5", 700: "C4", 800: "C3", 900: "C2", 1000: "C1",
  1100: "B5", 1200: "B4", 1300: "B3", 1400: "B2", 1500: "B1",
  1600: "A5", 1700: "A4", 1800: "A3", 1900: "A2", 2000: "A1", 2100: "S",
});

const DEFAULT_LIVE_LEAGUE_SETTINGS = Object.freeze({
  league: "",
  fragments: 0,
  diamonds: 0,
  maintenance_threshold: null,
  fragment_threshold: null,
  style: "A",
  accent_color: "",
  scale: 100,
  x: 50,
  y: 16,
  opacity: 100,
  show_bar: true,
  show_goal: true,
  configured: false,
  source: "manual",
  updated_at: 0,
});

function integer(value, min, max, fallback) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(min, Math.min(max, Math.floor(parsed)));
}

function optionalInteger(value, min, max) {
  if (value === null || value === undefined || value === "") return null;
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return null;
  return Math.max(min, Math.min(max, Math.floor(parsed)));
}

function normalizeAccentColor(value) {
  const color = String(value || "").trim();
  return /^#[0-9a-f]{6}$/i.test(color) ? color.toLowerCase() : "";
}

function normalizeLiveLeagueUpdate(raw = {}, roomId = "", updatedAt = Date.now()) {
  const input = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  const classType = integer(input.class_type, 0, 10_000, 0);
  const league = LEAGUE_BY_CLASS_TYPE[classType] || "";
  if (Number(input.rank_type) !== 13 || !league || !String(roomId || "")) return null;
  const nullable = (value, max = 2_000_000_000) => {
    if (value === null || value === undefined || value === "") return null;
    const parsed = Number(value);
    return Number.isFinite(parsed) ? Math.max(0, Math.min(max, Math.floor(parsed))) : null;
  };
  return {
    source: "tiktoklive",
    room_id: String(roomId).slice(0, 128),
    rank_type: 13,
    league,
    class_type: classType,
    star_count: nullable(input.star_count, 99),
    own_rank: nullable(input.own_rank),
    current_score: nullable(input.current_score),
    updated_at: integer(updatedAt, 0, Number.MAX_SAFE_INTEGER, 0),
  };
}

function publicLiveLeagueState(raw = {}) {
  const state = raw && typeof raw === "object" ? raw : {};
  const normalized = normalizeLiveLeagueUpdate(state, state.room_id, state.updated_at);
  if (!normalized) return null;
  return {
    source: normalized.source,
    league: normalized.league,
    class_type: normalized.class_type,
    star_count: normalized.star_count,
    own_rank: normalized.own_rank,
    current_score: normalized.current_score,
    updated_at: normalized.updated_at,
  };
}

function normalizeLiveLeagueSettings(raw = {}, updatedAt = undefined) {
  const input = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  const leagueValue = String(input.league || "").trim().toUpperCase();
  const league = LIVE_LEAGUES.includes(leagueValue) ? leagueValue : "";
  const maintenanceThreshold = optionalInteger(input.maintenance_threshold, 0, 2_000_000_000);
  const fragmentThreshold = optionalInteger(input.fragment_threshold, 1, 2_000_000_000);
  const configured = Boolean(league && maintenanceThreshold !== null && fragmentThreshold !== null
    && fragmentThreshold > maintenanceThreshold);

  return {
    league,
    fragments: integer(input.fragments, 0, 3, DEFAULT_LIVE_LEAGUE_SETTINGS.fragments),
    diamonds: integer(input.diamonds, 0, 2_000_000_000, DEFAULT_LIVE_LEAGUE_SETTINGS.diamonds),
    maintenance_threshold: maintenanceThreshold,
    fragment_threshold: fragmentThreshold,
    style: ["A", "B", "C"].includes(String(input.style || "").toUpperCase())
      ? String(input.style).toUpperCase() : DEFAULT_LIVE_LEAGUE_SETTINGS.style,
    accent_color: normalizeAccentColor(input.accent_color),
    scale: integer(input.scale, 50, 200, DEFAULT_LIVE_LEAGUE_SETTINGS.scale),
    x: integer(input.x, 0, 100, DEFAULT_LIVE_LEAGUE_SETTINGS.x),
    y: integer(input.y, 0, 100, DEFAULT_LIVE_LEAGUE_SETTINGS.y),
    opacity: integer(input.opacity, 20, 100, DEFAULT_LIVE_LEAGUE_SETTINGS.opacity),
    show_bar: input.show_bar !== false,
    show_goal: input.show_goal !== false,
    configured,
    source: "manual",
    updated_at: integer(updatedAt ?? input.updated_at, 0, Number.MAX_SAFE_INTEGER,
      DEFAULT_LIVE_LEAGUE_SETTINGS.updated_at),
  };
}

function validateLiveLeagueSettings(raw = {}) {
  const settings = normalizeLiveLeagueSettings(raw);
  if (!settings.league) throw new RangeError("Selecione uma divisão da Liga LIVE.");
  if (settings.maintenance_threshold === null || settings.fragment_threshold === null) {
    throw new RangeError("Informe as metas manuais de manutenção e de próximo fragmento.");
  }
  if (settings.fragment_threshold <= settings.maintenance_threshold) {
    throw new RangeError("A meta do próximo fragmento precisa superar a meta de manutenção.");
  }
  return settings;
}

module.exports = {
  LIVE_LEAGUES,
  LEAGUE_BY_CLASS_TYPE,
  DEFAULT_LIVE_LEAGUE_SETTINGS,
  normalizeLiveLeagueSettings,
  validateLiveLeagueSettings,
  normalizeLiveLeagueUpdate,
  publicLiveLeagueState,
};
