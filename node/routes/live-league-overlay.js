"use strict";

const crypto = require("crypto");
const { LIVE_LEAGUES, DEFAULT_LIVE_LEAGUE_SETTINGS } = require("../lib/live-league-overlay-settings");

module.exports = function registerLiveLeagueOverlayRoutes(app, { db, auth, getTenant, broadcastOverlayEvent, logStructuredEvent }) {
  const logWindows = new Map();

  function activeUser(req, res) {
    const user = db.getUserById(req.user.id);
    if (!user || user.status !== "active") {
      res.status(401).json({ success: false, error: "Conta inválida." });
      return null;
    }
    return user;
  }

  function queueSettingsLog(tenant, settings) {
    if (!logStructuredEvent || !tenant) return;
    const pending = logWindows.get(tenant.id);
    if (pending) {
      pending.settings = settings;
      pending.suppressed_count += 1;
      return;
    }
    const state = { settings, trace_id: crypto.randomUUID(), suppressed_count: 0 };
    logWindows.set(tenant.id, state);
    const timer = setTimeout(() => {
      logWindows.delete(tenant.id);
      logStructuredEvent(tenant, {
        category: "diagnostic",
        level: "debug",
        event: "overlay.live_league.settings.saved",
        source: "node",
        code: "LIVE_LEAGUE_SETTINGS_SAVED",
        trace_id: state.trace_id,
        message: "Preferências da sobreposição Liga LIVE atualizadas.",
        details: {
          configured: state.settings.configured,
          league: state.settings.league,
          fragments: state.settings.fragments,
          style: state.settings.style,
          scale: state.settings.scale,
          x: state.settings.x,
          y: state.settings.y,
          opacity: state.settings.opacity,
          show_bar: state.settings.show_bar,
          show_goal: state.settings.show_goal,
          source: "manual",
          suppressed_count: state.suppressed_count,
        },
      });
    }, 2000);
    timer.unref?.();
  }

  app.get("/api/live-league-overlay/settings", auth.requireAuth, (req, res) => {
    const user = activeUser(req, res);
    if (!user) return;
    const tenant = getTenant(user.id);
    res.set("Cache-Control", "no-store");
    return res.json({
      success: true,
      settings: db.getLiveLeagueOverlaySettings(user.id),
      live_state: db.getLiveLeagueOverlayState(user.id,
        tenant.sessionStarted ? String(tenant.currentRoomId || "") : ""),
      defaults: DEFAULT_LIVE_LEAGUE_SETTINGS,
      leagues: LIVE_LEAGUES,
      source: "manual",
    });
  });

  app.post("/api/live-league-overlay/settings", auth.requireAuth, (req, res) => {
    const user = activeUser(req, res);
    if (!user) return;
    const raw = req.body?.settings;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      return res.status(400).json({ success: false, error: "Configuração inválida." });
    }
    try {
      const settings = db.saveLiveLeagueOverlaySettings(user.id, raw);
      const tenant = getTenant(user.id);
      broadcastOverlayEvent(tenant, { type: "live_league_settings", settings });
      queueSettingsLog(tenant, settings);
      res.set("Cache-Control", "no-store");
      return res.json({ success: true, settings });
    } catch (error) {
      const invalid = error instanceof RangeError;
      if (logStructuredEvent) {
        logStructuredEvent(getTenant(user.id), {
          category: invalid ? "notice" : "error",
          level: invalid ? "warning" : "error",
          event: invalid ? "overlay.live_league.settings.rejected" : "overlay.live_league.settings.failed",
          source: "node",
          code: invalid ? "INVALID_LIVE_LEAGUE_SETTINGS" : "LIVE_LEAGUE_SETTINGS_SAVE_FAILED",
          trace_id: crypto.randomUUID(),
          message: invalid ? "A configuração da sobreposição Liga LIVE foi rejeitada."
            : "Não foi possível salvar a sobreposição Liga LIVE.",
          details: { error_type: String(error?.name || "Error").slice(0, 60) },
        });
      }
      return res.status(invalid ? 400 : 500).json({
        success: false,
        error: invalid ? error.message : "Não foi possível salvar as preferências.",
      });
    }
  });

  app.delete("/api/live-league-overlay/settings", auth.requireAuth, (req, res) => {
    const user = activeUser(req, res);
    if (!user) return;
    const settings = db.clearLiveLeagueOverlaySettings(user.id);
    const tenant = getTenant(user.id);
    broadcastOverlayEvent(tenant, { type: "live_league_settings", settings });
    queueSettingsLog(tenant, settings);
    res.set("Cache-Control", "no-store");
    return res.json({ success: true, settings });
  });

  return { queueSettingsLog };
};
