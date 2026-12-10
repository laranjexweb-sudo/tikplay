const crypto = require("crypto");

module.exports = function registerLiveConnectRoutes(app, { db, auth, requireFeature, getTenant, daemonSend, broadcastStatus, broadcastToClients, readTenantSettings, logStructuredEvent, corda, dueloInitialState }) {
function startTenantLive(user, { automatic = false, reason = "manual" } = {}) {
  const tenant = getTenant(user.id);
  const trace_id = crypto.randomUUID();
  if (!user.tiktok_username) {
    logStructuredEvent(tenant, { category: "notice", level: "warning", event: automatic ? "connection.auto_resume.rejected" : "connection.start.rejected",
      trace_id, code: "TIKTOK_USERNAME_MISSING", message: "Conexão não iniciada: usuário TikTok não configurado." });
    return { success: false, permanent: true, error: "Defina o usuário do TikTok no painel.", trace_id };
  }
  const engine = user.tiktok_engine || "tiktoklive";
  if (engine === "tiktools" && !user.tiktools_api_key) {
    logStructuredEvent(tenant, { category: "notice", level: "warning", event: automatic ? "connection.auto_resume.rejected" : "connection.start.rejected",
      trace_id, code: "TIKTOOLS_KEY_MISSING", message: "Conexão não iniciada: credencial do motor TikTools ausente." });
    return { success: false, permanent: true, error: "Defina a API key do Tik.Tools no painel.", trace_id };
  }
  logStructuredEvent(tenant, { category: "connection", level: "info",
    event: automatic ? "connection.auto_resume.requested" : "connection.start.requested",
    trace_id, message: automatic ? "Retomada automática da conexão com a live solicitada." : "Solicitação de conexão com a live recebida.",
    details: { engine, reason } });
  // Duplo clique/outra aba não deve abrir uma segunda sessão igual.
  if (tenant.sessionStarted && tenant.activeDaemonSessionId &&
      tenant.activeLiveUsername === user.tiktok_username && tenant.activeLiveEngine === engine) {
    logStructuredEvent(tenant, { category: "connection", level: "info", event: automatic ? "connection.auto_resume.already_running" : "connection.start.already_running",
      trace_id, message: "A conexão solicitada já está ativa." });
    return { success: true, already_running: true, message: "Monitoramento da live já ativo", trace_id };
  }
  const hadResumeIntent = db.hasActiveLiveConnection(user.id);
  const previousSession = {
    sessionStarted: tenant.sessionStarted,
    activeDaemonSessionId: tenant.activeDaemonSessionId,
    activeLiveUsername: tenant.activeLiveUsername,
    activeLiveEngine: tenant.activeLiveEngine,
    autoResumeSessionId: tenant.autoResumeSessionId,
    autoResumeExpectedRoomId: tenant.autoResumeExpectedRoomId,
  };
  const session_id = crypto.randomUUID();
  // Ativa a geração ANTES de enviar start: qualquer mensagem atrasada da geração
  // anterior passa a ser ignorada pelo guard em handleDaemonMessage.
  tenant.activeDaemonSessionId = session_id;
  tenant.activeLiveUsername = user.tiktok_username;
  tenant.activeLiveEngine = engine;
  tenant.autoResumeSessionId = automatic ? session_id : null;
  tenant.autoResumeExpectedRoomId = automatic ? String(tenant.currentRoomId || tenant.currentStatus?.room_id || "") : null;
  tenant.sessionStarted = true;
  db.saveActiveLiveConnection(user.id);
  const ok = daemonSend({
    cmd: "start",
    tenant_id: user.id,
    session_id,
    trace_id,
    username: user.tiktok_username,
    api_key: user.tiktools_api_key,
    settings: readTenantSettings(user.id),
    engine,
    tres_gifts: db.getTresGiftConfig(user.id),
    caca_config: db.getCacaConfig(user.id),
    game_recovery: (() => {
      const checkpoint = tenant.gameRecoveryCheckpoint;
      const roomId = String(tenant.currentRoomId || (tenant.currentStatus && tenant.currentStatus.room_id) || "");
      return checkpoint && tenant.gameState.active && !tenant.gameState.finished &&
        checkpoint.game_id === tenant.gameState.game_id && checkpoint.room_id && checkpoint.room_id === roomId
        ? { ...checkpoint, current_riddle: tenant.gameState.current_riddle || null } : null;
    })(),
  });
  if (!ok) {
    Object.assign(tenant, previousSession);
    if (!automatic && !hadResumeIntent) db.clearActiveLiveConnection(user.id);
    logStructuredEvent(tenant, { category: "error", level: "error", event: automatic ? "connection.auto_resume.failed" : "connection.start.failed",
      trace_id, code: "DAEMON_UNAVAILABLE", message: "Serviço Python indisponível para iniciar a conexão." });
    return { success: false, permanent: false, error: "Serviço Python indisponível", trace_id };
  }
  broadcastStatus(tenant, { state: automatic ? "reconnecting" : "connecting", user: user.tiktok_username,
    room_id: tenant.currentRoomId || "" });
  logStructuredEvent(tenant, { category: "connection", level: "info",
    event: automatic ? "connection.auto_resume.queued" : "connection.start.queued",
    trace_id, session_id, message: automatic ? "Comando de retomada enviado ao daemon." : "Comando de conexão enviado ao daemon.",
    details: { engine, reason } });
  // Ao iniciar a live, a ÁREA do Duelo fica DESATIVADA por padrão;
  // só entra quando o operador clicar em "Ativar Área".
  if (!automatic) dueloForceStop(user.id);
  return { success: true, message: automatic ? "Retomada automática iniciada" : "Conexão iniciada", trace_id };
}

app.post("/start-game", auth.requireAuth, requireFeature("connect"), (req, res) => {
  const user = db.getUserById(req.user.id);
  if (!user) return res.status(401).json({ success: false, error: "Usuário não encontrado" });
  res.json(startTenantLive(user));
});

app.post("/stop-game", auth.requireAuth, (req, res) => {
  const tenant = getTenant(req.user.id);
  const session_id = tenant.activeDaemonSessionId;
  const trace_id = crypto.randomUUID();
  const hadResumeIntent = db.hasActiveLiveConnection(req.user.id);
  // Uma solicitação explícita do streamer cancela a retomada persistida mesmo
  // quando o daemon está indisponível ou ainda inicializando.
  db.clearActiveLiveConnection(req.user.id);
  logStructuredEvent(tenant, { category: "connection", level: "info", event: "connection.stop.requested",
    trace_id, session_id, message: "Solicitação para desconectar a live recebida." });
  const ok = daemonSend({ cmd: "stop", tenant_id: req.user.id, session_id, trace_id });
  if (!ok) {
    if (hadResumeIntent) {
      tenant.sessionStarted = false;
      tenant.activeDaemonSessionId = null;
      tenant.activeLiveUsername = null;
      tenant.activeLiveEngine = null;
      tenant.autoResumeSessionId = null;
      tenant.autoResumeExpectedRoomId = null;
      broadcastStatus(tenant, { state: "offline", user: tenant.currentStatus?.user || "" }, { daemonUnavailable: true });
      logStructuredEvent(tenant, { category: "connection", level: "info", event: "connection.auto_resume.cancelled",
        trace_id, code: "STREAMER_REQUESTED_DISCONNECT",
        message: "Retomada automática cancelada por solicitação do streamer." });
      return res.json({ success: true, message: "Reconexão automática cancelada", trace_id });
    }
    logStructuredEvent(tenant, { category: "error", level: "error", event: "connection.stop.failed",
      trace_id, session_id, code: "DAEMON_UNAVAILABLE", message: "Serviço Python indisponível para desconectar." });
    return res.json({ success: false, error: "Servico Python indisponivel", trace_id });
  }
  // Invalidar já a geração para rejeitar eventos tardios após desconexão manual.
  tenant.sessionStarted = false;
  tenant.activeDaemonSessionId = null;
  tenant.activeLiveUsername = null;
  tenant.activeLiveEngine = null;
  tenant.autoResumeSessionId = null;
  tenant.autoResumeExpectedRoomId = null;
  broadcastStatus(tenant, { state: "offline", user: tenant.currentStatus?.user || "" });
  logStructuredEvent(tenant, { category: "connection", level: "info", event: "connection.stop.queued",
    trace_id, session_id, message: "Comando de desconexão enviado ao daemon." });
  dueloForceStop(req.user.id); // desconectar live também desativa a Área do Duelo
  res.json({ success: true, message: "Jogo encerrado", trace_id });
});

function dueloForceStop(userId) {
  daemonSend({ cmd: "corda_stop", tenant_id: userId });
  const cordaTenant = getTenant(userId);
  cordaTenant.cordaState = corda.initial(db.getCordaConfig(userId));
  broadcastToClients(cordaTenant.browserClients, cordaTenant.cordaState);
  const cfg = db.getDueloConfig(userId);
  daemonSend({ cmd: "duelo_stop", tenant_id: userId });
  const saved = db.saveDueloConfig(userId, { gifts: cfg.gifts || [], active: false, settings: cfg.settings || {} });
  const st = Object.assign({ type: "duelo_state" }, dueloInitialState(Object.assign({}, saved, { active: false })));
  const tenant = getTenant(userId);
  tenant.dueloState = st;
  broadcastToClients(tenant.browserClients, st);
  broadcastToClients(tenant.logClients, st);
}

  return { startTenantLive, dueloForceStop };
};
