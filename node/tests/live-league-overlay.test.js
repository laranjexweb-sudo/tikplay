"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const Database = require("better-sqlite3");
const {
  LIVE_LEAGUES,
  DEFAULT_LIVE_LEAGUE_SETTINGS,
  LEAGUE_BY_CLASS_TYPE,
  normalizeLiveLeagueSettings,
  normalizeLiveLeagueUpdate,
  publicLiveLeagueState,
  validateLiveLeagueSettings,
} = require("../lib/live-league-overlay-settings");
const createLiveLeagueOverlayDb = require("../db/live-league-overlay");
const { OVERLAY_IDS, publicOverlayPayload } = require("../lib/public-overlays");

test("Liga LIVE acompanha as 21 classes do schema e preserva os grupos visuais", () => {
  assert.equal(LIVE_LEAGUES.length, 21);
  assert.deepEqual(LIVE_LEAGUES, ["S", "A1", "A2", "A3", "A4", "A5", "B1", "B2", "B3", "B4", "B5",
    "C1", "C2", "C3", "C4", "C5", "D1", "D2", "D3", "D4", "D5"]);
  assert.equal(new Set(LIVE_LEAGUES.filter(value => value !== "S").map(value => value[0])).size, 4);
});

test("configuração manual valida liga, metas, fragmentos e ajustes visuais", () => {
  const settings = validateLiveLeagueSettings({
    league: "a2", fragments: 3, diamonds: 23900, maintenance_threshold: 18000,
    fragment_threshold: 40000, style: "c", scale: 185, x: 28, y: 66, opacity: 75,
    show_bar: false, show_goal: true,
  });
  assert.deepEqual({ league: settings.league, fragments: settings.fragments, style: settings.style,
    scale: settings.scale, x: settings.x, y: settings.y, opacity: settings.opacity, show_bar: settings.show_bar },
  { league: "A2", fragments: 3, style: "C", scale: 185, x: 28, y: 66, opacity: 75, show_bar: false });
  assert.equal(settings.configured, true);
  assert.equal(settings.source, "manual");
  const customColor = validateLiveLeagueSettings({ league: "B1", maintenance_threshold: 10,
    fragment_threshold: 20, accent_color: "#12aBcD" });
  assert.equal(customColor.accent_color, "#12abcd");
  assert.equal(validateLiveLeagueSettings({ league: "B1", maintenance_threshold: 10,
    fragment_threshold: 20, accent_color: "red" }).accent_color, "");
});

test("configuração não inventa divisão nem marca valores incompletos como prontos", () => {
  assert.deepEqual(normalizeLiveLeagueSettings(), { ...DEFAULT_LIVE_LEAGUE_SETTINGS });
  const incomplete = normalizeLiveLeagueSettings({ league: "A2", fragments: 1, diamonds: 100 });
  assert.equal(incomplete.configured, false);
  assert.throws(() => validateLiveLeagueSettings({ league: "Z9", maintenance_threshold: 10, fragment_threshold: 20 }), RangeError);
  assert.throws(() => validateLiveLeagueSettings({ league: "A2", maintenance_threshold: 20, fragment_threshold: 20 }), RangeError);
});

test("converte class_type oficial e preserva pontuação TikTok sem conversão", () => {
  assert.equal(LEAGUE_BY_CLASS_TYPE[1900], "A2");
  assert.equal(LEAGUE_BY_CLASS_TYPE[1600], "A5");
  assert.equal(LEAGUE_BY_CLASS_TYPE[2100], "S");
  const state = normalizeLiveLeagueUpdate({ rank_type: 13, class_type: 1900, star_count: 2,
    own_rank: 7, current_score: 34567 }, "room-1", 1000);
  assert.deepEqual(state, { source: "tiktoklive", room_id: "room-1", rank_type: 13,
    league: "A2", class_type: 1900, star_count: 2, own_rank: 7, current_score: 34567, updated_at: 1000 });
  assert.equal(normalizeLiveLeagueUpdate({ rank_type: 12, class_type: 1900 }, "room-1"), null);
  assert.equal(normalizeLiveLeagueUpdate({ rank_type: 13, class_type: 9999 }, "room-1"), null);
  const clean = publicLiveLeagueState({ ...state, tenant_id: 9, api_key: "secret" });
  assert.equal(clean.league, "A2");
  assert.equal(Object.hasOwn(clean, "room_id"), false);
  assert.equal(Object.hasOwn(clean, "tenant_id"), false);
  assert.equal(Object.hasOwn(clean, "api_key"), false);
});

test("os quatro estados de fragmentos mantêm exatamente três indicadores no componente", () => {
  const source = fs.readFileSync(path.join(__dirname, "../public/overlays/live-league/overlay.js"), "utf8");
  const template = source.match(/const pieces = \(\) => '([^']+)'/);
  assert.ok(template);
  assert.equal((template[1].match(/class=\\?"tp-live-league__piece\\?"/g) || []).length, 3);
  for (let fragments = 0; fragments <= 3; fragments += 1) {
    assert.equal(normalizeLiveLeagueSettings({ league: "A2", fragments }).fragments, fragments);
  }
});

test("preferências persistem e ficam isoladas por tenant", () => {
  const sqlite = new Database(":memory:");
  sqlite.exec(`CREATE TABLE live_league_overlay_settings (
    tenant_id INTEGER PRIMARY KEY, settings_json TEXT NOT NULL DEFAULT '{}', updated_at INTEGER NOT NULL DEFAULT 0
  ); CREATE TABLE live_league_overlay_state (
    tenant_id INTEGER NOT NULL, room_id TEXT NOT NULL, state_json TEXT NOT NULL DEFAULT '{}',
    updated_at INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (tenant_id, room_id)
  )`);
  const store = createLiveLeagueOverlayDb(sqlite);
  const saved = store.saveLiveLeagueOverlaySettings(10, { league: "B4", fragments: 2, diamonds: 1000,
    maintenance_threshold: 500, fragment_threshold: 2500, style: "B" }, 1234);
  assert.equal(saved.updated_at, 1234);
  assert.equal(store.getLiveLeagueOverlaySettings(10).league, "B4");
  assert.equal(store.getLiveLeagueOverlaySettings(11).configured, false);
  store.saveLiveLeagueOverlayState(10, "room-a", { rank_type: 13, class_type: 1900,
    star_count: 1, own_rank: 3, current_score: 700 });
  store.saveLiveLeagueOverlayState(10, "room-b", { rank_type: 13, class_type: 1800,
    star_count: 2, own_rank: 4, current_score: 800 });
  assert.equal(store.getLiveLeagueOverlayState(10, "room-a").league, "A2");
  assert.equal(store.getLiveLeagueOverlayState(10, "room-b").league, "A3");
  assert.equal(store.getLiveLeagueOverlayState(11, "room-a"), null);
  const cleared = store.clearLiveLeagueOverlaySettings(10, 2345);
  assert.equal(cleared.configured, false);
  assert.equal(store.getLiveLeagueOverlaySettings(10).league, "");
  sqlite.close();
});

test("overlay público recebe apenas configurações de Liga LIVE sanitizadas", () => {
  assert.ok(Object.hasOwn(OVERLAY_IDS, "live-league"));
  const payload = publicOverlayPayload("live-league", { type: "live_league_settings", settings: {
    configured: true, source: "tiktoklive", league: "A2", fragments: 1, diamonds: 23900,
    maintenance_threshold: 18000, fragment_threshold: 40000, style: "A", scale: 100,
    x: 50, y: 16, opacity: 100, show_bar: true, show_goal: true, updated_at: 42,
    tenant_id: 999, api_key: "secret", room_id: "private",
  } });
  assert.equal(payload.settings.source, "manual");
  assert.equal(payload.settings.league, "A2");
  assert.equal(payload.settings.configured, true);
  assert.equal(Object.hasOwn(payload.settings, "tenant_id"), false);
  assert.equal(Object.hasOwn(payload.settings, "api_key"), false);
  assert.equal(Object.hasOwn(payload.settings, "room_id"), false);
  assert.equal(publicOverlayPayload("live-league", { type: "live_league_settings", settings: { configured: true, league: "X1" } }).settings.configured, false);
});

test("Liga LIVE permanece oculta no painel do streamer", () => {
  const html = fs.readFileSync(path.join(__dirname, "../public/control-panel.html"), "utf8");
  const row = html.match(/<div class="tp-overlay-row tp-live-league-row"[^>]*>/);
  assert.ok(row);
  assert.match(row[0], /data-temporarily-hidden/);
  assert.match(row[0], /\bhidden\b/);
});
