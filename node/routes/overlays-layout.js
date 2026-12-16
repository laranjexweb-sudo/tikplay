module.exports = function registerOverlaysLayoutRoutes(app, { db, auth, getTenant, broadcastToClients, broadcastOverlayEvent, logStructuredEvent }) {
  function requireActiveLikesOverlayAccount(req, res, next) {
    const user = db.getUserById(req.user.id);
    if (!user || user.status !== "active") {
      return res.status(401).json({ success: false, error: "Conta invalida" });
    }
    next();
  }

  function requireLikesOverlayVersion(req, res, next) {
    const version = String(req.query.version || "v3");
    if (version !== "v2" && version !== "v3") {
      return res.status(400).json({ success: false, error: "Versao deve ser v2 ou v3" });
    }
    req.likesOverlayVersion = version;
    next();
  }

  app.get("/api/likes-overlay/layout", auth.requireAuth, requireActiveLikesOverlayAccount, requireLikesOverlayVersion, (req, res) => {
    res.set("Cache-Control", "no-store");
    res.json({
      success: true,
      version: req.likesOverlayVersion,
      layout: db.getLikesOverlayLayout(req.user.id, req.likesOverlayVersion),
      options: db.LIKES_OVERLAY_OPTIONS,
      defaults: db.DEFAULT_LIKES_OVERLAY_LAYOUT,
    });
  });

  app.post("/api/likes-overlay/layout", auth.requireAuth, requireActiveLikesOverlayAccount, requireLikesOverlayVersion, (req, res) => {
    const layout = req.body && req.body.layout;
    if (!layout || typeof layout !== "object" || Array.isArray(layout)) {
      return res.status(400).json({ success: false, error: "Layout invalido" });
    }
    try {
      const version = req.likesOverlayVersion;
      // Valida/normaliza os campos (x/y/scale/count + personalização). Valores
      // inválidos lançam e viram 400 (sem aceitar CSS arbitrário).
      const saved = db.saveLikesOverlayLayout(req.user.id, version, layout);
      const tenant = getTenant(req.user.id);
      broadcastToClients(tenant.browserClients, { type: "likes_overlay_layout", version, layout: saved });
      res.json({ success: true, version, layout: saved });
    } catch (e) {
      if (e instanceof RangeError) return res.status(400).json({ success: false, error: "Versao invalida" });
      return res.status(400).json({ success: false, error: e.message || "Layout invalido" });
    }
  });

  app.get("/api/likes-christmas/settings", auth.requireAuth, requireActiveLikesOverlayAccount, (req, res) => {
    res.set("Cache-Control", "no-store");
    res.json({
      success: true,
      settings: db.getLikesChristmasOverlaySettings(req.user.id),
      defaults: db.DEFAULT_LIKES_CHRISTMAS_OVERLAY_SETTINGS,
    });
  });

  const christmasSettingsLogWindows = new Map();
  function queueChristmasSettingsSaved(tenantId, settings) {
    const pending = christmasSettingsLogWindows.get(tenantId);
    if (pending) { pending.settings = settings; pending.suppressed_count += 1; return; }
    const state = { settings, suppressed_count: 0 };
    christmasSettingsLogWindows.set(tenantId, state);
    const timer = setTimeout(() => {
      christmasSettingsLogWindows.delete(tenantId);
      logStructuredEvent(getTenant(tenantId), {
        category: "diagnostic", level: "debug", event: "overlay.likes_christmas_settings.saved",
        message: "Preferências do ranking natalino de curtidas atualizadas.", code: "LIKES_CHRISTMAS_SETTINGS_SAVED",
        details: { ...state.settings, suppressed_count: state.suppressed_count },
      });
    }, 2000);
    timer.unref?.();
  }

  app.post("/api/likes-christmas/settings", auth.requireAuth, requireActiveLikesOverlayAccount, (req, res) => {
    const settings = req.body && req.body.settings;
    if (!settings || typeof settings !== "object" || Array.isArray(settings)) {
      logStructuredEvent(getTenant(req.user.id), {
        category: "notice", level: "warning", event: "overlay.likes_christmas_settings.rejected",
        message: "A configuração do ranking natalino foi rejeitada.", code: "INVALID_SETTINGS",
      });
      return res.status(400).json({ success: false, error: "Configuração inválida." });
    }
    try {
      const normalized = db.normalizeLikesChristmasOverlaySettings(settings, true);
      const saved = db.saveLikesChristmasOverlaySettings(req.user.id, normalized);
      const tenant = getTenant(req.user.id);
      broadcastOverlayEvent(tenant, { type: "likes_christmas_settings", settings: saved });
      queueChristmasSettingsSaved(req.user.id, saved);
      return res.json({ success: true, settings: saved });
    } catch (error) {
      logStructuredEvent(getTenant(req.user.id), {
        category: "error", level: "error", event: "overlay.likes_christmas_settings.failed",
        message: "Não foi possível salvar as preferências do ranking natalino.", code: "LIKES_CHRISTMAS_SETTINGS_SAVE_FAILED",
        details: { error_type: String(error?.name || "Error").slice(0, 60) },
      });
      return res.status(error instanceof Error && /inválido|intervalo permitido/.test(error.message) ? 400 : 500)
        .json({ success: false, error: error instanceof Error && /inválido|intervalo permitido/.test(error.message)
          ? error.message : "Não foi possível salvar as preferências." });
    }
  });

  const giftRankingLayoutLogWindows = new Map();
  function logGiftRankingLayoutSaved(tenantId, layout) {
    const pending = giftRankingLayoutLogWindows.get(tenantId);
    if (pending) {
      pending.layout = layout;
      pending.suppressed_count += 1;
      return;
    }
    const state = { layout, suppressed_count: 0 };
    giftRankingLayoutLogWindows.set(tenantId, state);
    const timer = setTimeout(() => {
      giftRankingLayoutLogWindows.delete(tenantId);
      logStructuredEvent(getTenant(tenantId), {
        category: "diagnostic", level: "debug", event: "overlay.gift_ranking_layout.saved",
        message: "Preferências do ranking de diamantes atualizadas.", code: "LAYOUT_SAVED",
        details: { ...state.layout, suppressed_count: state.suppressed_count },
      });
    }, 2000);
    timer.unref?.();
  }

  app.get("/api/gift-ranking/layout", auth.requireAuth, requireActiveLikesOverlayAccount, (req, res) => {
    res.set("Cache-Control", "no-store");
    return res.json({
      success: true,
      layout: db.getGiftRankingOverlayLayout(req.user.id),
      defaults: db.DEFAULT_GIFT_RANKING_OVERLAY_LAYOUT,
      configured: db.hasGiftRankingOverlayLayout(req.user.id),
    });
  });

  app.post("/api/gift-ranking/layout", auth.requireAuth, requireActiveLikesOverlayAccount, (req, res) => {
    const layout = req.body && req.body.layout;
    if (!layout || typeof layout !== "object" || Array.isArray(layout)) {
      logStructuredEvent(getTenant(req.user.id), {
        category: "notice", level: "warning", event: "overlay.gift_ranking_layout.rejected",
        message: "A configuração do ranking de diamantes foi rejeitada.", code: "INVALID_LAYOUT",
      });
      return res.status(400).json({ success: false, error: "Layout invalido" });
    }
    let normalized;
    try {
      normalized = db.normalizeGiftRankingOverlayLayout(layout, true);
    } catch (error) {
      logStructuredEvent(getTenant(req.user.id), {
        category: "notice", level: "warning", event: "overlay.gift_ranking_layout.rejected",
        message: "A configuração do ranking de diamantes foi rejeitada.", code: "INVALID_LAYOUT",
      });
      return res.status(400).json({ success: false, error: error.message || "Layout invalido" });
    }
    try {
      const saved = db.saveGiftRankingOverlayLayout(req.user.id, normalized);
      const tenant = getTenant(req.user.id);
      broadcastToClients(tenant.browserClients, { type: "gift_ranking_layout", layout: saved });
      logGiftRankingLayoutSaved(req.user.id, saved);
      return res.json({ success: true, layout: saved });
    } catch (error) {
      logStructuredEvent(getTenant(req.user.id), {
        category: "error", level: "error", event: "overlay.gift_ranking_layout.failed",
        message: "Não foi possível salvar os ajustes do ranking de diamantes.", code: "LAYOUT_SAVE_FAILED",
      });
      return res.status(500).json({ success: false, error: "Não foi possível salvar os ajustes." });
    }
  });

  const giftRankingVerticalLayoutLogWindows = new Map();
  function logGiftRankingVerticalLayoutSaved(tenantId, layout) {
    const pending = giftRankingVerticalLayoutLogWindows.get(tenantId);
    if (pending) {
      pending.layout = layout;
      pending.suppressed_count += 1;
      return;
    }
    const state = { layout, suppressed_count: 0 };
    giftRankingVerticalLayoutLogWindows.set(tenantId, state);
    const timer = setTimeout(() => {
      giftRankingVerticalLayoutLogWindows.delete(tenantId);
      logStructuredEvent(getTenant(tenantId), {
        category: "diagnostic", level: "debug", event: "overlay.gift_ranking_vertical_layout.saved",
        message: "Preferências do ranking vertical de diamantes atualizadas.", code: "LAYOUT_SAVED",
        details: { ...state.layout, suppressed_count: state.suppressed_count },
      });
    }, 2000);
    timer.unref?.();
  }

  app.get("/api/gift-ranking/vertical-layout", auth.requireAuth, requireActiveLikesOverlayAccount, (req, res) => {
    res.set("Cache-Control", "no-store");
    const configured = db.hasGiftRankingVerticalOverlayLayout(req.user.id);
    return res.json({
      success: true,
      // A primeira visita do V4 herda a posição atual do V3, que antes era
      // compartilhada. O painel grava esse ponto de partida como preferência V4.
      layout: configured
        ? db.getGiftRankingVerticalOverlayLayout(req.user.id)
        : db.getGiftRankingOverlayLayout(req.user.id),
      defaults: db.DEFAULT_GIFT_RANKING_VERTICAL_OVERLAY_LAYOUT,
      configured,
    });
  });

  app.post("/api/gift-ranking/vertical-layout", auth.requireAuth, requireActiveLikesOverlayAccount, (req, res) => {
    const layout = req.body && req.body.layout;
    if (!layout || typeof layout !== "object" || Array.isArray(layout)) {
      logStructuredEvent(getTenant(req.user.id), {
        category: "notice", level: "warning", event: "overlay.gift_ranking_vertical_layout.rejected",
        message: "A configuração do ranking vertical foi rejeitada.", code: "INVALID_LAYOUT",
      });
      return res.status(400).json({ success: false, error: "Layout invalido" });
    }
    let normalized;
    try {
      normalized = db.normalizeGiftRankingVerticalOverlayLayout(layout, true);
    } catch (error) {
      logStructuredEvent(getTenant(req.user.id), {
        category: "notice", level: "warning", event: "overlay.gift_ranking_vertical_layout.rejected",
        message: "A configuração do ranking vertical foi rejeitada.", code: "INVALID_LAYOUT",
      });
      return res.status(400).json({ success: false, error: error.message || "Layout invalido" });
    }
    try {
      const saved = db.saveGiftRankingVerticalOverlayLayout(req.user.id, normalized);
      const tenant = getTenant(req.user.id);
      broadcastToClients(tenant.browserClients, { type: "gift_ranking_vertical_layout", layout: saved });
      logGiftRankingVerticalLayoutSaved(req.user.id, saved);
      return res.json({ success: true, layout: saved });
    } catch (error) {
      logStructuredEvent(getTenant(req.user.id), {
        category: "error", level: "error", event: "overlay.gift_ranking_vertical_layout.failed",
        message: "Não foi possível salvar os ajustes do ranking vertical.", code: "LAYOUT_SAVE_FAILED",
      });
      return res.status(500).json({ success: false, error: "Não foi possível salvar os ajustes." });
    }
  });

  app.get("/api/presenter-level/layout", auth.requireAuth, requireActiveLikesOverlayAccount, (req, res) => {
    res.set("Cache-Control", "no-store");
    res.json({
      success: true,
      layout: db.getPresenterLevelOverlayLayout(req.user.id),
      defaults: db.DEFAULT_PRESENTER_LEVEL_OVERLAY_LAYOUT,
    });
  });

  app.post("/api/presenter-level/layout", auth.requireAuth, requireActiveLikesOverlayAccount, (req, res) => {
    const layout = req.body && req.body.layout;
    if (!layout || typeof layout !== "object" || Array.isArray(layout)) {
      return res.status(400).json({ success: false, error: "Layout invalido" });
    }
    try {
      const saved = db.savePresenterLevelOverlayLayout(req.user.id, layout);
      broadcastToClients(getTenant(req.user.id).browserClients, { type: "presenter_level_layout", layout: saved });
      return res.json({ success: true, layout: saved });
    } catch (error) {
      return res.status(400).json({ success: false, error: error.message || "Layout invalido" });
    }
  });

  app.get("/api/presenter-level-v2/layout", auth.requireAuth, requireActiveLikesOverlayAccount, (req, res) => {
    res.set("Cache-Control", "no-store");
    res.json({ success: true, layout: db.getPresenterLevelV2OverlayLayout(req.user.id), defaults: db.DEFAULT_PRESENTER_LEVEL_V2_OVERLAY_LAYOUT });
  });

  app.post("/api/presenter-level-v2/layout", auth.requireAuth, requireActiveLikesOverlayAccount, (req, res) => {
    const layout = req.body && req.body.layout;
    if (!layout || typeof layout !== "object" || Array.isArray(layout)) {
      return res.status(400).json({ success: false, error: "Layout invalido" });
    }
    try {
      const saved = db.savePresenterLevelV2OverlayLayout(req.user.id, layout);
      broadcastToClients(getTenant(req.user.id).browserClients, { type: "presenter_level_v2_layout", layout: saved });
      return res.json({ success: true, layout: saved });
    } catch (error) {
      return res.status(400).json({ success: false, error: error.message || "Layout invalido" });
    }
  });

  app.post("/api/presenter-level/test", auth.requireAuth, (req, res) => {
    const tenant = getTenant(req.user.id);
    const scenarios = {
      "same-tier": { before: 23, after: 24 },
      "tier-change": { before: 29, after: 30 },
    };
    const scenario = req.body?.scenario || "tier-change";
    const transition = scenarios[scenario];
    if (!transition) {
      return res.status(400).json({ success: false, error: "Cenario de teste invalido" });
    }
    const axis = req.body?.axis || "gifter";
    if (!["gifter", "fanclub"].includes(axis)) {
      return res.status(400).json({ success: false, error: "Eixo de nivel invalido" });
    }
    const delivered = broadcastToClients(tenant.browserClients, {
      type: "level_up",
      axis,
      before: transition.before,
      after: transition.after,
      user: `tikplay-test-${scenario}`,
      nickname: "Teste TikPlay",
      avatar: "",
      room_id: tenant.currentRoomId || "",
      test: true,
    });
    if (!delivered) {
      return res.json({ success: false, error: "Nenhuma fonte de sobreposição está conectada. Abra o link no OBS e tente novamente." });
    }
    res.json({ success: true, delivered });
  });
};
