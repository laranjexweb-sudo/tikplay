"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const vm = require("node:vm");
const Database = require("better-sqlite3");
const { createGiftGalleryService } = require("../lib/gift-gallery");
const { OVERLAY_IDS, publicOverlayPayload, broadcastOverlayEvent } = require("../lib/public-overlays");
const createGiftGalleryDb = require("../db/gift-gallery");
const registerPublicOverlayRoutes = require("../routes/public-overlays");

const saved = new Map();
const settings = new Map();
const db = {
  getGiftById(id) {
    return ({ "10": { name: "Rosa", name_pt: "Rosa", icon_local: "10.webp", diamond_count: 1 },
      "20": { name: "Crown", name_pt: "Coroa", icon_local: "20.webp", diamond_count: 100 } })[String(id)] || null;
  },
  getGiftGalleryState(id) { return saved.get(id) || null; },
  saveGiftGalleryState(id, value) { saved.set(id, structuredClone(value)); },
  getGiftGallerySettings(id) { return settings.get(id) || { enabled: true }; },
};
const service = createGiftGalleryService(db);

function update(tenant, gifts, options = {}) {
  return service.applyUpdate(tenant, { room_id: "room-a", period: 12, end_time_in_ms: 9900,
    gifts, trace_id: "trace-test", ...options });
}

const first = { id: 1, currentRoomId: "room-a", sessionStarted: true };
const initial = update(first, [
  { gift_id: "10", goal_count: 4, sponsor_id: "0" },
  { gift_id: "20", goal_count: 3, sponsor_id: "77" },
]);
assert.equal(initial.accepted, true);
assert.equal(initial.state.total, 2);
assert.equal(initial.state.illuminated, 1);
assert.equal(initial.state.remaining, 1);
assert.equal(initial.state.gifts[0].name, "Rosa");
assert.equal(initial.state.gifts[0].image, "/gift-images/10.webp");
assert.equal(initial.state.gifts[1].sponsor_id, "77", "sponsor ID is persisted internally for later attribution matching");
assert.equal(initial.state.gifts[1].illuminated_by, null, "unknown gallery history does not invent a participant identity");
assert.equal(initial.transitions.length, 0, "initial partial or complete state must not celebrate");

const transition = update(first, [
  { gift_id: "10", goal_count: 4, sponsor_id: "88", author: { user_id: "88", nickname: "Ana", avatar: "https://cdn.test/a.webp" } },
  { gift_id: "20", goal_count: 3, sponsor_id: "77" },
]);
assert.equal(transition.transitions.length, 1);
assert.equal(transition.transitions[0].nickname, "Ana");
assert.equal(transition.transitions[0].completed, true);
assert.equal(transition.state.gifts[0].illuminated_by.nickname, "Ana", "participant identity stays in persistent gallery state");
assert.equal(transition.state.gifts[0].illuminated_by.avatar, "https://cdn.test/a.webp");
const duplicate = update(first, [
  { gift_id: "10", goal_count: 4, sponsor_id: "88" },
  { gift_id: "20", goal_count: 3, sponsor_id: "77" },
]);
assert.equal(duplicate.changed, false);
assert.equal(duplicate.transitions.length, 0, "duplicate snapshots must not replay celebrations");
assert.equal(duplicate.state.gifts[0].illuminated_by.nickname, "Ana", "repeated panel updates keep the matched sponsor identity");
assert.equal(service.snapshot(first).state.progress, 100);
const restoredTenant = { id: 1, currentRoomId: "room-a", sessionStarted: true };
assert.equal(createGiftGalleryService(db).snapshot(restoredTenant).state.gifts[0].illuminated_by.nickname, "Ana",
  "participant identity survives loading the persisted gallery in a new service instance");

const switchedTenant = { id: 4, currentRoomId: "room-a", sessionStarted: true, giftGalleryState: initial.state };
const roomReset = service.onLiveSessionStart(switchedTenant, "room-b", false);
assert.equal(roomReset.cause, "room_changed");
assert.equal(roomReset.state.room_id, "room-b");
assert.equal(roomReset.state.gifts.length, 0, "gallery from the prior connected TikTok account is cleared on room change");
assert.equal(service.snapshot(switchedTenant).status, "synchronizing");
assert.equal(service.snapshot(switchedTenant).state, null, "snapshot never serves the prior account's gallery after a room switch");
assert.equal(service.onLiveSessionStart(switchedTenant, "room-b", false), null, "same-room reconnect keeps the active gallery");
assert.equal(service.onLiveSessionStart(switchedTenant, "room-b", true).cause, "new_live", "confirmed same-room new live clears the old gallery");

const otherTenant = { id: 2, currentRoomId: "room-a", sessionStarted: true };
assert.equal(service.snapshot(otherTenant).state, null, "tenant state is isolated");
const noAuthorTenant = { id: 3, currentRoomId: "room-a", sessionStarted: true };
update(noAuthorTenant, [{ gift_id: "10", sponsor_id: "0" }]);
const noAttribution = update(noAuthorTenant, [{ gift_id: "10", sponsor_id: "77" }]);
assert.equal(noAttribution.transitions.length, 1, "an illuminated gift still updates the overlay when the optional profile match is unavailable");
assert.equal(noAttribution.transitions[0].nickname, "Participante", "an unavailable identity uses a generic label without guessing");
assert.equal(noAuthorTenant.giftGalleryState.gifts[0].illuminated_by, null);
const sponsorChanged = update(first, [{ gift_id: "10", sponsor_id: "99" }]);
assert.equal(sponsorChanged.state.gifts[0].illuminated_by, null, "a different sponsor never inherits the previous participant");
const cycleAttribution = { id: 5, currentRoomId: "room-a", sessionStarted: true };
update(cycleAttribution, [{ gift_id: "10", sponsor_id: "55", author: { user_id: "55", nickname: "Carla" } }]);
const nextCycleAttribution = update(cycleAttribution, [{ gift_id: "10", sponsor_id: "55" }], { period: 13, end_time_in_ms: 10000 });
assert.equal(nextCycleAttribution.state.gifts[0].illuminated_by, null,
  "a weekly cycle change does not carry the prior cycle's sponsor attribution");
const restartedLive = { id: 6, currentRoomId: "room-a", sessionStarted: true };
update(restartedLive, [{ gift_id: "20", sponsor_id: "77",
  author: { user_id: "77", nickname: "Bruno", avatar: "https://cdn.test/b.webp" } }], { period: 20, end_time_in_ms: 20000 });
const liveReset = service.onLiveSessionStart(restartedLive, "room-a", true);
assert.equal(liveReset.state.gifts.length, 0, "new live still resets the gallery progress");
assert.equal(liveReset.state.sponsor_history.length, 1, "same-room donor identity is retained separately from progress");
const afterRestartUpdate = update(restartedLive, [{ gift_id: "20", sponsor_id: "77" }], { period: 20, end_time_in_ms: 20000 });
assert.equal(afterRestartUpdate.state.gifts[0].illuminated_by.nickname, "Bruno",
  "the stored donor name is restored after a live restart within the same gallery cycle");
assert.equal(afterRestartUpdate.state.gifts[0].illuminated_by.avatar, "https://cdn.test/b.webp");
const weeklyReset = update(restartedLive, [{ gift_id: "20", sponsor_id: "77" }], { period: 21, end_time_in_ms: 21000 });
assert.equal(weeklyReset.state.gifts[0].illuminated_by, null,
  "a changed gallery period prevents donor names from leaking into the next weekly cycle");
assert.equal(update(first, [{ gift_id: "10", sponsor_id: "1" }], { room_id: "wrong-room" }).accepted, false);
const cycle = update(first, [
  { gift_id: "10", sponsor_id: "1" }, { gift_id: "20", sponsor_id: "0" },
], { period: 13, end_time_in_ms: 10000 });
assert.equal(cycle.cycle_changed, true);
assert.equal(cycle.transitions.length, 0, "new gallery cycle starts without replaying old progress");

const clean = publicOverlayPayload("gift-gallery", { type: "gift_gallery_state", state: {
  room_id: "room-a", cycle_id: "13:10000", gifts: [
    { gift_id: "10", name: "Rosa", image: "/gift-images/10.webp", diamonds: 1, lit: true, sponsor_id: "private",
      illuminated_by: { nickname: "Ana", avatar: "https://cdn.test/a.webp" } },
    { gift_id: "20", name: "Coroa", image: "https://outside.test/gift.webp", lit: true },
  ],
} });
assert.equal(clean.state.gifts.length, 2);
assert.equal(clean.state.gifts[0].sponsor_id, undefined);
assert.equal(Object.hasOwn(clean.state, "sponsor_history"), false, "internal donor history is not exposed to public overlays");
assert.deepEqual(clean.state.gifts[0].illuminated_by, { nickname: "Ana", avatar: "https://cdn.test/a.webp" });
assert.equal(clean.state.gifts[1].image, "", "only local gift images are exposed");
const publicSettings = publicOverlayPayload("gift-gallery", { type: "gift_gallery_settings", settings: {
  display_mode: "compact", compact_rotation_seconds: 1, compact_scale: 120, compact_show_remaining: false,
} }).settings;
assert.equal(publicSettings.display_mode, "compact");
assert.equal(publicSettings.compact_rotation_seconds, 2, "compact rotation is clamped server-side");
assert.equal(publicSettings.compact_scale, 100, "compact size is clamped to the available canvas");
assert.equal(publicSettings.compact_show_remaining, false);
assert.equal(publicOverlayPayload("gift-gallery", { type: "gift_gallery_settings", settings: { display_mode: "other" } }).settings.display_mode, "normal");
assert.equal(OVERLAY_IDS["gift-gallery"], "/overlays/gift-gallery/overlay.html");
const publicTenant = { id: 1, overlayClients: new Map(), sessionStarted: true, currentRoomId: "room-a" };
let snapshotResponse = null;
const routes = new Map();
const publicApp = { get(route, ...handlers) { routes.set(route, handlers); }, post() {} };
registerPublicOverlayRoutes(publicApp, {
  db: { getOverlayCredentialByHash: () => ({ tenant_id: 1 }), getUserById: () => ({ status: "active" }) },
  auth: {}, getTenant: () => publicTenant, diamondTree: {}, liveLikesState: {}, giftGallery: service,
});
routes.get("/api/public-overlays/:overlayId/snapshot").at(-1)(
  { params: { overlayId: "gift-gallery" }, query: { key: "k".repeat(40) } },
  { set() { return this; }, json(value) { snapshotResponse = value; } },
);
assert.equal(snapshotResponse.success, true);
assert.equal(snapshotResponse.state.total, 2);
const sent = [];
publicTenant.overlayClients.set("gift-gallery", [{ send(data) { sent.push(JSON.parse(data)); } }]);
broadcastOverlayEvent(publicTenant, { type: "gift_gallery_state", state: transition.state });
assert.equal(sent[0].type, "gift_gallery_state");
assert.equal(sent[0].state.gifts[0].sponsor_id, undefined);
assert.equal(sent[0].state.gifts[0].illuminated_by.nickname, "Ana");

const dbPath = path.join(os.tmpdir(), `tikplay-gift-gallery-${process.pid}.db`);
const sqlite = new Database(dbPath);
try {
  sqlite.exec("CREATE TABLE gift_gallery_state (tenant_id INTEGER PRIMARY KEY, settings_json TEXT NOT NULL DEFAULT '{}', state_json TEXT NOT NULL DEFAULT '{}', updated_at INTEGER NOT NULL DEFAULT 0)");
  const galleryDb = createGiftGalleryDb(sqlite);
  const preferences = galleryDb.saveGiftGallerySettings(1, { gifts_per_page: 99, finale_seconds: 50 });
  assert.equal(preferences.gifts_per_page, 5);
  assert.equal(preferences.finale_seconds, 12);
  assert.equal(preferences.visual_theme, "orbita");
  assert.equal(preferences.display_mode, "normal", "existing streamers keep normal mode by default");
  assert.equal(preferences.compact_rotation_seconds, 4);
  const compactPreferences = galleryDb.saveGiftGallerySettings(1, { display_mode: "compact", compact_rotation_seconds: 1, compact_scale: 30, compact_show_progress: false });
  assert.equal(compactPreferences.display_mode, "compact");
  assert.equal(compactPreferences.compact_rotation_seconds, 2);
  assert.equal(compactPreferences.compact_scale, 50);
  assert.equal(compactPreferences.compact_show_progress, false);
  assert.equal(galleryDb.saveGiftGallerySettings(1, { visual_theme: "geek_arcade" }).visual_theme, "geek_arcade");
  assert.equal(galleryDb.saveGiftGallerySettings(1, { visual_theme: "unknown" }).visual_theme, "orbita");
  assert.equal(galleryDb.getGiftGallerySettings(2).gifts_per_page, 5);
  galleryDb.saveGiftGalleryState(1, cycle.state);
  assert.equal(galleryDb.getGiftGalleryState(1).cycle_id, "13:10000");
  assert.equal(galleryDb.getGiftGalleryState(2), null);
} finally {
  sqlite.close();
  try { fs.unlinkSync(dbPath); } catch {}
}

const html = fs.readFileSync(path.join(__dirname, "../public/overlays/gift-gallery/overlay.html"), "utf8");
const overlayJs = fs.readFileSync(path.join(__dirname, "../public/overlays/gift-gallery/overlay.js"), "utf8");
const panelHtml = fs.readFileSync(path.join(__dirname, "../public/control-panel.html"), "utf8");
const panelJs = fs.readFileSync(path.join(__dirname, "../public/ui/panel-gift-gallery.js"), "utf8");
const serverSource = fs.readFileSync(path.join(__dirname, "../server.js"), "utf8");
const compactCss = fs.readFileSync(path.join(__dirname, "../public/overlays/gift-gallery/compact.css"), "utf8");
const giftNamesJs = fs.readFileSync(path.join(__dirname, "../public/ui/gift-name-pt.js"), "utf8");
const giftNamesContext = { window: {} };
vm.runInNewContext(giftNamesJs, giftNamesContext);
assert.equal(giftNamesContext.window.TikPlayGiftNames.toPortuguese("Blow a kiss"), "Mandar Beijo");
assert.equal(giftNamesContext.window.TikPlayGiftNames.toPortuguese("Nome sem tradução"), "Nome sem tradução");
assert.match(html, /gift-gallery\/overlay\.js/);
assert.match(html, /compact\.css\?v=/);
assert.match(html, /id="compactView"/);
assert.match(html, /id="compactProgressFill"/);
assert.match(overlayJs, /overlay=gift-gallery/);
assert.match(overlayJs, /gift_gallery_illuminated/);
assert.match(overlayJs, /function updateSponsorBadge\(button, gift\)/, "normal gallery cards identify their persistent sponsor");
assert.match(overlayJs, /classList\.toggle\("pending", gift\.lit !== true\)/, "pending gifts receive a dimmed visual state");
assert.match(overlayJs, /tile-sponsor-name/, "the gallery label contains the participant who illuminated the gift");
assert.match(overlayJs, /label\.textContent = nickname \|\| "Iluminado"/, "the donor name is shown without a long prefix inside Geek cards");
assert.match(overlayJs, /const displayedName = gift\.lit \? \(presenterName \|\| "Iluminado"\) : giftName/, "an illuminated gift replaces its gift title with its presenter name");
assert.match(overlayJs, /const showDisplayedName = gift\.lit \|\| settings\.show_names/, "presenter names remain visible on illuminated cards");
assert.match(overlayJs, /const visible = gifts\.slice\(page \* count, page \* count \+ count\)/, "illuminated gifts remain in the normal gallery pages");
assert.match(overlayJs, /function renderCompact\(gifts, total\)/, "compact gallery rotates through illuminated and pending gifts");
assert.match(overlayJs, /Iluminado por \$\{gift\.illuminated_by\.nickname\}/, "compact gallery shows the stored participant");
assert.match(overlayJs, /TikPlayGiftNames\?\.toPortuguese/);
assert.match(overlayJs, /syncGiftTicker\(button\)/, "long gift names are measured and animated only when they overflow");
assert.match(overlayJs, /Math\.max\(4, Math\.min\(10, Math\.round\(name\.scrollWidth \/ 42\)\)\)/, "long gift names scroll faster and stay duration-bounded");
assert.match(overlayJs, /tile-name-duplicate/, "marquee duplicates the label for a seamless scroll");
const galleryCss = fs.readFileSync(path.join(__dirname, "../public/overlays/gift-gallery/orbita.css"), "utf8");
const geekCss = fs.readFileSync(path.join(__dirname, "../public/overlays/gift-gallery/geek.css"), "utf8");
assert.match(geekCss, /justify-content:\s*space-between;/, "Geek theme keeps the title and counter on a shared header row");
assert.match(geekCss, /header span,\s*\.theme-geek-arcade header span \{\s*display:\s*none;/, "Geek themes omit the redundant theme-name label from the overlay");
assert.match(galleryCss, /gift-name-marquee/);
assert.match(galleryCss, /\.tile-label\{min-width:0;max-width:100%;box-sizing:border-box\}/, "gift label stays within its own tile");
assert.match(galleryCss, /\.tile-name-viewport\{display:block;flex:1 1 0;width:0;min-width:0;max-width:100%;overflow:hidden;text-align:center\}/, "every gift name gets a fixed share of its tile before overflow measurement");
assert.match(galleryCss, /\.row\{gap:1\.2cqw\}[\s\S]*?\.row>\.tile\{flex:0 1 11cqw;width:11cqw;max-width:11cqw\}/, "gift names have a visible gap between normal-mode columns");
assert.match(galleryCss, /\.tile\.marquee \.tile-name-track\{margin:0;animation:gift-name-marquee[^}]+\.35s infinite\}/, "long-name scrolling begins promptly while remaining inside the tile");
assert.match(overlayJs, /icon_local:\s*gift\?\.icon_local\s*\|\|\s*gift\?\.image/, "live snapshot image paths reach the shared gift image resolver");
assert.match(html, /orbita\.css\?v=20261229-v11/);
assert.match(compactCss, /compact-pending \.compact-gift \{ opacity: \.58/);
assert.match(compactCss, /compact-illuminated \.compact-gift \{ opacity: 1/);
assert.match(html, /geek\.css\?v=20261229-v8/);
assert.match(html, /overlay\.js\?v=20261229-v11/);
assert.match(geekCss, /\.theme-geek-hud \.tile-sponsor-avatar,[\s\S]*?width:\s*4\.2cqw;[\s\S]*?height:\s*4\.2cqw;/, "Geek donor photos are enlarged and anchored in the lower-right corner");
assert.match(geekCss, /\.theme-geek-hud \.tile-sponsor-name,[\s\S]*?display:\s*none;/, "the small illuminated badge label is hidden after the donor name moves into the title position");
assert.match(geekCss, /\.theme-geek-hud \.art,[\s\S]*?width:\s*min\(100%,\s*14\.5cqw\);[\s\S]*?height:\s*14\.5cqw;/, "normal Geek gift artwork expands to use more of its card area");
assert.match(geekCss, /\.theme-geek-arcade \.row\s*\{[\s\S]*?height:\s*22cqw;/, "Geek Arcade reserves enough row height for the larger gift artwork");
assert.match(geekCss, /\.theme-geek-hud \.row > \.tile,[\s\S]*?flex:\s*1 1 0;[\s\S]*?width:\s*auto;[\s\S]*?max-width:\s*none;/, "Geek cards override the later narrow Orbit column width and fill the row");
assert.match(overlayJs, /theme-geek-arcade/);
assert.match(overlayJs, /function renderCompact\(/);
assert.match(overlayJs, /function nextCompactGift\(/);
assert.match(overlayJs, /function playCompactQueue\(/);
assert.match(overlayJs, /function playCompactQueue\([\s\S]*?compactEventSequence \+= 1[\s\S]*?render\(\);/, "each compact celebration forces a fresh gift entrance");
assert.match(overlayJs, /compact-celebrating/, "compact live events expose a celebration state for CSS animation");
assert.match(overlayJs, /settings\.display_mode === "compact"/);
assert.match(overlayJs, /previewMode = demoMode && params\.get\("preview"\) === "1"/);
assert.match(overlayJs, /classList\.add\("preview-mode"\)/);
assert.match(compactCss, /aspect-ratio:\s*1/);
assert.match(compactCss, /compact-scene\s*\{\s*position:\s*absolute;\s*top:\s*14%;\s*left:\s*18%;/, "compact gift art uses the prototype's dedicated central area");
assert.match(compactCss, /theme-geek-hud \.compact-beam,[\s\S]*?theme-geek-arcade \.compact-pedestal \{ display: none; \}/, "HUD and Arcade do not inherit Orbit's pedestal");
assert.match(compactCss, /theme-geek-hud/);
assert.match(compactCss, /theme-geek-arcade/);
assert.match(compactCss, /transform:\s*scale\(var\(--compact-scale/);
assert.match(compactCss, /compact-view\.compact-celebrating \.compact-gift/);
assert.match(compactCss, /@keyframes compact-celebrate/);
assert.match(compactCss, /theme-orbita #gallery::before \{\s*inset: 1cqw;\s*border-radius: inherit;\s*background:[\s\S]*?radial-gradient\(#ffffff5c \.4cqw, transparent \.6cqw\) 0 0 \/ 17cqw 19cqw,[\s\S]*?#0b1130;/, "Orbit background and dotted texture follow the prototype");
assert.match(compactCss, /theme-orbita \.compact-pedestal \{\s*position: absolute;\s*z-index: 1;\s*inset: 57% 20% 34%;/, "Orbit light ring matches the prototype's oval placement");
assert.match(compactCss, /theme-orbita \.compact-pedestal::before \{[\s\S]*?inset: -36cqw -6cqw 45%;[\s\S]*?clip-path: polygon\(0 0, 100% 0, 86% 100%, 14% 100%\)/, "Orbit beam follows the prototype's tapered light");
assert.doesNotMatch(geekCss, /image-rendering:\s*pixelated/i, "Geek theme keeps original catalog artwork smooth");
assert.match(panelHtml, /data-gallery-setting="visual_theme"/);
assert.match(panelHtml, /data-gallery-mode-choice="compact"/);
assert.match(panelHtml, /data-gallery-setting="display_mode"/);
assert.match(panelHtml, /data-gallery-setting="compact_rotation_seconds"/);
assert.match(panelHtml, /data-gallery-setting="compact_scale"/);
assert.match(panelJs, /data-gallery-setting-value="compact_scale"/);
assert.match(panelJs, /data-gallery-mode-choice/);
assert.match(panelJs, /tpGiftGalleryScheduleSave\(delay = 750\)/, "gallery edits are autosaved after a short debounce");
assert.match(panelJs, /!tpGiftGalleryDirty && !tpGiftGallerySaving/, "background polling preserves unsaved gallery edits");
assert.match(panelJs, /tpGiftGalleryRevision/, "save responses cannot overwrite newer edits");
const levelDiagnosticsStart = serverSource.indexOf("function logLevelObservationSummary");
assert.ok(levelDiagnosticsStart > 0, "server contains the optional level diagnostic helper");
for (const mapName of ["giftGallerySummaryAt", "giftGalleryRejectAt"]) {
  const mapDeclaration = serverSource.indexOf(`const ${mapName} = new Map();`);
  assert.ok(mapDeclaration >= 0 && mapDeclaration < levelDiagnosticsStart,
    `${mapName} is in server scope, not inside the optional level diagnostic helper`);
}
const panelGalleryCss = fs.readFileSync(path.join(__dirname, "../public/ui/tikplay-gift-gallery.css"), "utf8");
assert.match(panelGalleryCss, /is-compact[^\n]*width:min\(100%,16rem\)/, "compact panel preview stays small and square");
assert.match(panelGalleryCss, /tp-gift-gallery-preview\{[^\n]*background:transparent\}/, "preview frame has no opaque backdrop");
assert.match(panelJs, /classList\.toggle\("is-geek"/, "preview frame follows the selected Geek aspect ratio");
assert.match(galleryCss, /body\.preview-mode\{background:transparent!important\}/, "preview hides page background and branding");
assert.match(panelHtml, /data-gallery-preview-title/);
assert.match(panelHtml, /data-gift-gallery-preview/);
assert.doesNotMatch(panelHtml, /tp-gift-gallery-summary|data-gallery-sync/, "status summary and manual refresh are omitted from the preview panel");
assert.doesNotMatch(panelJs, /tpGiftGalleryRenderSummary|tpGiftGalleryRequestSync|tpGiftGalleryPollTimer/, "preview no longer polls only to update the removed status summary");
assert.match(panelJs, /stableOverlayUrl\("gift-gallery"\)/);
assert.match(panelJs, /gift_gallery_demo/);

console.log("gift-gallery tests passed");
