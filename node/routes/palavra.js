const crypto = require("crypto");

module.exports = function registerPalavraRoutes(app, { db, auth, tenants, getTenant, featureAllowed, liveOnline, daemonSend, broadcastToClients, readTenantGiftConfig, readTenantSettings, logPalavraDebug }) {
// ---------------- Game state / history ----------------

function loadTenantGameState(tenantId) {
  const user = db.getUserById(tenantId);
  if (!user) return null;
  const tenant = getTenant(tenantId);
  const liveGifts = tenant.gameState.hint_gifts || [];
  const savedGifts = (readTenantGiftConfig(tenantId).hint_gifts || []);
  const liveRiddles = tenant.gameState.riddle_gifts || [];
  const savedRiddles = (readTenantGiftConfig(tenantId).riddle_gifts || []);
  return {
    ...tenant.gameState,
    hint_gifts: savedGifts.length ? savedGifts : liveGifts,
    riddle_gifts: savedRiddles.length ? savedRiddles : liveRiddles,
    settings: readTenantSettings(tenantId),
    current_word: tenant.currentWord,
    python_connected: !!tenant.currentStatus && tenant.currentStatus.state === "connected",
    last_status: tenant.currentStatus,
  };
}

app.get("/api/game-state", auth.requireAuth, (req, res) => {
  res.json({ success: true, ...loadTenantGameState(req.user.id) });
});

app.get("/api/history", auth.requireAuth, (req, res) => {
  const user = req.user.id;
  const th = db.getTenantHistory(user);
  const games = db.getGamesPaged(user, {
    page: req.query.page,
    pageSize: req.query.pageSize,
    search: req.query.search,
    from: req.query.from,
    to: req.query.to,
  });
  res.json({ games, played: th.played_words, last_id: th.last_id });
});

app.get("/api/winners", auth.requireAuth, (req, res) => {
  const ranking = db.getWeeklyWins(req.user.id, 10);
  res.json({ success: true, ranking });
});

app.get("/api/ranking-live", auth.requireAuth, (req, res) => {
  const tenant = tenants.get(req.user.id);
  const liveRoom = (tenant && tenant.currentStatus && tenant.currentStatus.room_id) || "";
  if (!liveRoom) return res.json({ success: true, live_room_id: "", ranking: [] });
  const ranking = db.getLiveWins(req.user.id, liveRoom, 10);
  res.json({ success: true, live_room_id: liveRoom, ranking });
});

// ---------------- Game control ----------------

app.post("/api/new-game", auth.requireAuth, (req, res) => {
  const tenantId = req.user.id;
  const traceId = crypto.randomUUID();
  const user = db.getUserById(tenantId);
  if (user && !featureAllowed(user, "games")) {
    logPalavraDebug(tenants.get(tenantId), "start.rejected", { reason: "feature_unavailable", trace_id: traceId });
    return res.status(403).json({ success: false, error: "Funcionalidade nao liberada para sua conta", trace_id: traceId });
  }
  const tenant = tenants.get(tenantId);
  const gs = tenant && tenant.gameState || {};
  const gameInProgress = !!(gs.active && !gs.finished);
  logPalavraDebug(tenant, "start.click", {
    game_id: gs.game_id || null,
    trace_id: traceId,
    current_status: gameInProgress ? "running" : (gs.finished ? "finished" : "idle"),
    guess_count: Number(gs.guess_count) || 0,
    room_id: tenant && tenant.currentStatus && tenant.currentStatus.room_id || null,
  });
  if (gameInProgress) {
    logPalavraDebug(tenant, "start.replaces_in_progress", {
      game_id: gs.game_id || null,
      trace_id: traceId,
      guess_count: Number(gs.guess_count) || 0,
    });
  }
  if (!liveOnline(tenant)) {
    logPalavraDebug(tenant, "start.rejected", { reason: "live_offline", game_id: gs.game_id || null, trace_id: traceId });
    return res.json({ success: false, error: "Live offline — conecte a live antes de iniciar a Palavra Secreta", trace_id: traceId });
  }
  const config = readTenantGiftConfig(tenantId);
  const ok = daemonSend({
    cmd: "new_game",
    tenant_id: tenantId,
    trace_id: traceId,
    hint_gifts: config.hint_gifts || [],
    riddle_gifts: config.riddle_gifts || [],
    size_gift: config.size_gift || "",
    letter_gift: config.letter_gift || "",
  });
  if (!ok) {
    logPalavraDebug(tenant, "start.rejected", { reason: "daemon_unavailable", game_id: gs.game_id || null, trace_id: traceId });
    return res.json({ success: false, error: "Servico Python indisponivel", trace_id: traceId });
  }
  logPalavraDebug(tenant, "start.queued", { replaces_game_id: gs.game_id || null, trace_id: traceId });
  res.json({ success: true, trace_id: traceId });
});

app.post("/api/end-game", auth.requireAuth, (req, res) => {
  const tenantId = req.user.id;
  const traceId = crypto.randomUUID();
  const tenant = tenants.get(tenantId);
  const gs = tenant && tenant.gameState || {};
  logPalavraDebug(tenant, "end.click", {
    game_id: gs.game_id || null,
    trace_id: traceId,
    current_status: gs.active ? (gs.finished ? "finished" : "running") : "idle",
    guess_count: Number(gs.guess_count) || 0,
  });
  if (!gs.active || gs.finished) {
    logPalavraDebug(tenant, "end.rejected", { reason: "game_not_active", game_id: gs.game_id || null, trace_id: traceId });
    return res.json({ success: false, error: "Não há uma partida ativa para encerrar", trace_id: traceId });
  }
  if (!tenant || !tenant.sessionStarted || !tenant.activeDaemonSessionId) {
    logPalavraDebug(tenant, "end.rejected", { reason: "session_unavailable", game_id: gs.game_id || null, trace_id: traceId });
    return res.json({ success: false, error: "A sessão do jogo não está disponível para encerrar a partida", trace_id: traceId });
  }
  const ok = daemonSend({
    cmd: "end_game",
    tenant_id: tenantId,
    trace_id: traceId,
  });
  if (!ok) {
    logPalavraDebug(tenant, "end.rejected", { reason: "daemon_unavailable", game_id: gs.game_id || null, trace_id: traceId });
    return res.json({ success: false, error: "Servico Python indisponivel", trace_id: traceId });
  }
  logPalavraDebug(tenant, "end.queued", {
    game_id: gs.game_id || null,
    trace_id: traceId,
    connection_state: tenant.currentStatus && tenant.currentStatus.state || "unknown",
  });
  res.json({ success: true, trace_id: traceId });
});

app.post("/api/game/manual-action", auth.requireAuth, (req, res) => {
  const tenantId = req.user.id;
  const traceId = crypto.randomUUID();
  const action = (req.body && req.body.action) || "";
  const cmd = action === "riddle" ? "manual_riddle" : action === "hint" ? "manual_hint" : null;
  const tenant = tenants.get(tenantId);
  const gs = tenant && tenant.gameState || {};
  logPalavraDebug(tenant, "manual_action.click", {
    action: action || null,
    trace_id: traceId,
    game_id: gs.game_id || null,
    game_status: gs.active ? (gs.finished ? "finished" : "running") : "idle",
    guess_count: Number(gs.guess_count) || 0,
  });
  if (!cmd) {
    logPalavraDebug(tenant, "manual_action.rejected", { action: action || null, reason: "invalid_action", trace_id: traceId });
    return res.json({ success: false, error: "action invalida (use hint ou riddle)", trace_id: traceId });
  }
  if (!liveOnline(tenant)) {
    logPalavraDebug(tenant, "manual_action.rejected", { action, reason: "live_offline", game_id: gs.game_id || null, trace_id: traceId });
    return res.json({ success: false, error: "Live offline — conecte a live antes de usar", trace_id: traceId });
  }
  const ok = daemonSend({ cmd, tenant_id: tenantId, trace_id: traceId });
  if (!ok) {
    logPalavraDebug(tenant, "manual_action.rejected", { action, reason: "daemon_unavailable", game_id: gs.game_id || null, trace_id: traceId });
    return res.json({ success: false, error: "Servico Python indisponivel", trace_id: traceId });
  }
  logPalavraDebug(tenant, "manual_action.queued", { action, game_id: gs.game_id || null, trace_id: traceId });
  res.json({ success: true, trace_id: traceId });
});

app.post("/api/play-riddle", auth.requireAuth, (req, res) => {
  const tenantId = req.user.id;
  const tenant = tenants.get(tenantId);
  if (!tenant) {
    return res.json({ success: false, error: "Tenant nao encontrado" });
  }
  const traceId = crypto.randomUUID();
  logPalavraDebug(tenant, "riddle.play_requested", {
    trace_id: traceId,
    game_id: tenant.gameState && tenant.gameState.game_id || null,
    stage: tenant.gameState && tenant.gameState.current_riddle_stage || null,
    riddle_visible: !!(tenant.gameState && tenant.gameState.display && tenant.gameState.display.riddle_visible),
  });
  broadcastToClients(tenant.browserClients, { type: "riddle_play", trace_id: traceId });
  res.json({ success: true, trace_id: traceId });
});

app.post("/api/game/display-action", auth.requireAuth, (req, res) => {
  const tenantId = req.user.id;
  const tenant = tenants.get(tenantId);
  if (!tenant) {
    return res.json({ success: false, error: "Tenant nao encontrado" });
  }
  const gs = tenant.gameState;
  if (!gs.display) gs.display = { riddle_visible: false, ranking_view: "live" };
  const action = String((req.body && req.body.action) || "").trim();
  const traceId = crypto.randomUUID();
  const payload = { type: "display_action", action, trace_id: traceId };
  const displayBefore = {
    riddle_visible: !!gs.display.riddle_visible,
    ranking_view: gs.display.ranking_view || "live",
  };
  logPalavraDebug(tenant, "display_action.click", {
    action: action || null,
    trace_id: traceId,
    game_id: gs.game_id || null,
    before_riddle_visible: displayBefore.riddle_visible,
    before_ranking_view: displayBefore.ranking_view,
  });

  switch (action) {
    case "show_riddle":
      gs.display.riddle_visible = true;
      break;
    case "close_riddle":
      gs.display.riddle_visible = false;
      broadcastToClients(tenant.browserClients, payload);
      broadcastToClients(tenant.logClients, payload);
      logPalavraDebug(tenant, "riddle.closed", {
        trace_id: traceId,
        game_id: gs.game_id || null,
        stage: gs.current_riddle_stage || null,
        was_visible: displayBefore.riddle_visible,
      });
      return res.json({ success: true, message: "Charada fechada no OBS.", riddle_visible: false, trace_id: traceId });
    case "change_ranking": {
      const order = ["round", "live", "weekly", "hidden"];
      const cur = gs.display.ranking_view || "live";
      const next = order[(order.indexOf(cur) + 1) % order.length] || "live";
      gs.display.ranking_view = next;
      payload.ranking_view = next;
      broadcastToClients(tenant.browserClients, payload);
      broadcastToClients(tenant.logClients, payload);
      logPalavraDebug(tenant, "ranking.view_changed", {
        trace_id: traceId,
        game_id: gs.game_id || null,
        from: cur,
        to: next,
        guess_count: Number(gs.guess_count) || 0,
      });
      return res.json({ success: true, ranking_view: next, message: "Ranking alterado para " + rankingLabel(next) + ".", trace_id: traceId });
    }
    case "show_ranking":
      gs.display.ranking_view = String((req.body && req.body.ranking_view) || "live").trim() || "live";
      payload.ranking_view = gs.display.ranking_view;
      break;
    case "hide_ranking":
      gs.display.ranking_view = "hidden";
      payload.ranking_view = "hidden";
      break;
    case "close_winner":
    case "clear_screen":
      // Reservado para futuras acoes visuais
      break;
    case "show_postgame":
      gs.display.postgame_visible = true;
      payload.postgame_visible = true;
      break;
    case "close_postgame":
      gs.display.postgame_visible = false;
      payload.postgame_visible = false;
      break;
    default:
      logPalavraDebug(tenant, "display_action.rejected", {
        trace_id: traceId,
        action: action || null,
        game_id: gs.game_id || null,
        reason: "unknown_action",
      });
      return res.json({ success: false, error: "Action desconhecida: " + action });
  }
  broadcastToClients(tenant.browserClients, payload);
  broadcastToClients(tenant.logClients, payload);
  logPalavraDebug(tenant, "display_action.applied", {
    trace_id: traceId,
    action,
    game_id: gs.game_id || null,
    riddle_visible: !!gs.display.riddle_visible,
    ranking_view: gs.display.ranking_view || "live",
    postgame_visible: !!gs.display.postgame_visible,
  });
  res.json({ success: true, ...gs.display, trace_id: traceId });
});

function rankingLabel(view) {
  const map = { round: "Ranking da Rodada", live: "Ranking da Live", weekly: "Ranking Semanal", hidden: "Oculto" };
  return map[view] || view;
}

app.post("/api/game/room-link", auth.requireAuth, (req, res) => {
  const user = db.getUserById(req.user.id);
  if (!user) {
    return res.status(401).json({ success: false, error: "Usuario nao encontrado" });
  }
  const token = auth.signToken(user, { ttl: "365d" });
  res.json({ success: true, token, room: user.room_code || "" });
});

};
