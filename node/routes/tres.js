const crypto = require("crypto");

module.exports = function registerTresRoutes(app, {
  db,
  auth,
  tenants,
  getTenant,
  requireFeature,
  liveOnline,
  daemonSend,
  broadcastToClients,
  logStructuredEvent,
}) {
  app.post("/api/tres/start", auth.requireAuth, requireFeature("tres"), (req, res) => {
    const tenantId = req.user.id;
    const tenant = tenants.get(tenantId);
    const traceId = crypto.randomUUID();
    const suppliedWord = !!String((req.body && req.body.palavra) || "").trim();
    logStructuredEvent(tenant, {
      category: "game", level: "info", event: "tres.start.requested", game: "tres", trace_id: traceId,
      message: "Solicitação para iniciar 3 Dicas recebida.",
      details: { custom_word_supplied: suppliedWord },
    });
    if (!liveOnline(tenant)) {
      logStructuredEvent(tenant, {
        category: "notice", level: "warning", event: "tres.start.rejected", game: "tres", trace_id: traceId,
        code: "LIVE_OFFLINE", message: "3 Dicas não iniciou porque a live está offline.",
      });
      return res.json({ success: false, error: "Live offline — conecte a live antes de iniciar o Jogo dos 3 Pontinhos", trace_id: traceId });
    }
    const ok = daemonSend({ cmd: "tres_start", tenant_id: tenantId, trace_id: traceId, palavra: (req.body && req.body.palavra) || "" });
    if (!ok) {
      logStructuredEvent(tenant, {
        category: "error", level: "error", event: "tres.start.failed", game: "tres", trace_id: traceId,
        code: "DAEMON_UNAVAILABLE", message: "3 Dicas não iniciou porque o serviço de jogo está indisponível.",
      });
      return res.json({ success: false, error: "Servico Python indisponivel", trace_id: traceId });
    }
    logStructuredEvent(tenant, {
      category: "game", level: "info", event: "tres.start.queued", game: "tres", trace_id: traceId,
      message: "Solicitação de início de 3 Dicas enviada ao serviço de jogo.",
    });
    res.json({ success: true, trace_id: traceId });
  });

  app.post("/api/tres/stop", auth.requireAuth, (req, res) => {
    const tenantId = req.user.id;
    const tenant = tenants.get(tenantId);
    const traceId = crypto.randomUUID();
    logStructuredEvent(tenant, { category: "game", level: "info", event: "tres.stop.requested", game: "tres", trace_id: traceId, message: "Solicitação para parar 3 Dicas recebida." });
    const ok = daemonSend({ cmd: "tres_stop", tenant_id: tenantId, trace_id: traceId });
    if (!ok) {
      logStructuredEvent(tenant, { category: "error", level: "error", event: "tres.stop.failed", game: "tres", trace_id: traceId, code: "DAEMON_UNAVAILABLE", message: "Não foi possível enviar o comando para parar 3 Dicas." });
      return res.json({ success: false, error: "Servico Python indisponivel", trace_id: traceId });
    }
    logStructuredEvent(tenant, { category: "game", level: "info", event: "tres.stop.queued", game: "tres", trace_id: traceId, message: "Comando para parar 3 Dicas enviado." });
    res.json({ success: true, trace_id: traceId });
  });

  app.post("/api/tres/pause", auth.requireAuth, (req, res) => {
    const tenantId = req.user.id;
    const tenant = tenants.get(tenantId);
    const traceId = crypto.randomUUID();
    logStructuredEvent(tenant, { category: "game", level: "info", event: "tres.pause.requested", game: "tres", trace_id: traceId, message: "Solicitação para pausar 3 Dicas recebida." });
    const ok = daemonSend({ cmd: "tres_pause", tenant_id: tenantId, trace_id: traceId });
    if (!ok) {
      logStructuredEvent(tenant, { category: "error", level: "error", event: "tres.pause.failed", game: "tres", trace_id: traceId, code: "DAEMON_UNAVAILABLE", message: "Não foi possível enviar o comando para pausar 3 Dicas." });
      return res.json({ success: false, error: "Servico Python indisponivel", trace_id: traceId });
    }
    logStructuredEvent(tenant, { category: "game", level: "info", event: "tres.pause.queued", game: "tres", trace_id: traceId, message: "Comando para pausar 3 Dicas enviado." });
    res.json({ success: true, trace_id: traceId });
  });

  app.post("/api/tres/resume", auth.requireAuth, (req, res) => {
    const tenantId = req.user.id;
    const tenant = tenants.get(tenantId);
    const traceId = crypto.randomUUID();
    logStructuredEvent(tenant, { category: "game", level: "info", event: "tres.resume.requested", game: "tres", trace_id: traceId, message: "Solicitação para retomar 3 Dicas recebida." });
    const ok = daemonSend({ cmd: "tres_resume", tenant_id: tenantId, trace_id: traceId });
    if (!ok) {
      logStructuredEvent(tenant, { category: "error", level: "error", event: "tres.resume.failed", game: "tres", trace_id: traceId, code: "DAEMON_UNAVAILABLE", message: "Não foi possível enviar o comando para retomar 3 Dicas." });
      return res.json({ success: false, error: "Servico Python indisponivel", trace_id: traceId });
    }
    logStructuredEvent(tenant, { category: "game", level: "info", event: "tres.resume.queued", game: "tres", trace_id: traceId, message: "Comando para retomar 3 Dicas enviado." });
    res.json({ success: true, trace_id: traceId });
  });

  app.post("/api/tres/reset", auth.requireAuth, (req, res) => {
    const tenantId = req.user.id;
    const tenant = tenants.get(tenantId);
    const traceId = crypto.randomUUID();
    logStructuredEvent(tenant, { category: "game", level: "info", event: "tres.reset.requested", game: "tres", trace_id: traceId, message: "Solicitação para resetar 3 Dicas recebida." });
    const ok = daemonSend({ cmd: "tres_reset", tenant_id: tenantId, trace_id: traceId });
    if (!ok) {
      logStructuredEvent(tenant, { category: "error", level: "error", event: "tres.reset.failed", game: "tres", trace_id: traceId, code: "DAEMON_UNAVAILABLE", message: "Não foi possível enviar o comando para resetar 3 Dicas." });
      return res.json({ success: false, error: "Servico Python indisponivel" });
    }
    logStructuredEvent(tenant, { category: "game", level: "info", event: "tres.reset.queued", game: "tres", trace_id: traceId, message: "Comando para resetar 3 Dicas enviado." });
    res.json({ success: true, trace_id: traceId });
  });

  app.post("/api/tres/config", auth.requireAuth, (req, res) => {
    const config = (req.body && req.body.config) || {};
    const tenant = tenants.get(req.user.id);
    const traceId = crypto.randomUUID();
    logStructuredEvent(tenant, {
      category: "game", level: "info", event: "tres.config.save_requested", game: "tres", trace_id: traceId,
      message: "Solicitação para salvar a configuração de 3 Dicas recebida.",
      details: { size_gift_configured: !!config.size, letter_gift_configured: !!config.letter,
        ticket_configured: !!config.ticket, stage_times: config.stage_times || [120, 60, 30],
        stage_points: config.stage_points || [30, 20, 10] },
    });
    try {
      db.saveTresGiftConfig(req.user.id, {
        size: config.size || "",
        letter: config.letter || "",
        ticket: config.ticket || "",
        stage_times: config.stage_times || [120, 60, 30],
        stage_points: config.stage_points || [30, 20, 10],
      });
    } catch (e) {
      logStructuredEvent(tenant, {
        category: "error", level: "error", event: "tres.config.save_failed", game: "tres", trace_id: traceId,
        code: "TRES_CONFIG_SAVE_FAILED", message: "Não foi possível salvar a configuração de 3 Dicas.",
        details: { error_type: e && e.name || "Error" },
      });
      return res.json({ success: false, error: e.message, trace_id: traceId });
    }
    const ok = daemonSend({ cmd: "tres_config", tenant_id: req.user.id, trace_id: traceId, config });
    if (!ok) {
      logStructuredEvent(tenant, {
        category: "notice", level: "warning", event: "tres.config.apply_failed", game: "tres", trace_id: traceId,
        code: "DAEMON_UNAVAILABLE", message: "Configuração salva, mas não foi aplicada à rodada ativa.",
      });
      return res.json({ success: false, error: "Servico Python indisponivel", trace_id: traceId });
    }
    logStructuredEvent(tenant, {
      category: "game", level: "info", event: "tres.config.apply_queued", game: "tres", trace_id: traceId,
      message: "Configuração salva e enviada ao serviço de 3 Dicas.",
    });
    res.json({ success: true, trace_id: traceId });
  });

  app.get("/api/tres/config", auth.requireAuth, (req, res) => {
    res.json({ success: true, config: db.getTresGiftConfig(req.user.id) });
  });

  app.get("/api/tres/state", auth.requireAuth, (req, res) => {
    const tid = req.user.id;
    const tenant = tenants.get(tid);
    const st = (tenant && tenant.tresState) || {
      active: false, round_id: 0, stage: 0, stage_remaining: 0, stage_time: 0, stage_points: 0,
      paused: false, finished: false, timeout: false, palavra: null, palavra_len: 0, first_letter: "",
      size_revealed: false, first_letter_revealed: false, dicas: [], winner: null,
      gift_config: { size: "", letter: "", ticket: "" }, stage_times: [120, 60, 30], stage_points: [30, 20, 10],
    };
    res.json({ success: true, ...st });
  });

  app.get("/api/tres/weekly", auth.requireAuth, (req, res) => {
    res.json({ success: true, weekly: db.getTresWeekly(req.user.id, 10) });
  });

  // Testes VISUAIS do 3 Dicas — efeitos só na tela (não altera regras/pontuação/ranking)
  app.post("/api/tres/test", auth.requireAuth, (req, res) => {
    const tenant = getTenant(req.user.id);
    const traceId = crypto.randomUUID();
    const action = String((req.body && req.body.action) || "").trim();
    const nickname = String((req.body && req.body.nickname) || "Streamer");
    const avatar = String((req.body && req.body.avatar) || "");
    const payload = { type: "tres_test", action, nickname, avatar, user: "streamer" };

    if (action === "dica") {
      payload.stage = Math.max(1, Math.min(3, parseInt((req.body && req.body.stage) || 1, 10) || 1));
    } else if (action === "presente") {
      payload.kind = (req.body && req.body.kind) === "letter" ? "letter" : "size";
      payload.len = Math.max(3, parseInt((req.body && req.body.len) || 7, 10) || 7);
      payload.letter = String((req.body && req.body.letter) || "A").charAt(0);
    } else if (action === "passe" || action === "apoiador") {
      /* entrou como apoiador */
    } else if (action === "vencedor") {
      payload.pontos = Math.max(1, parseInt((req.body && req.body.pontos) || 30, 10) || 30);
      payload.multiplicador = !!(req.body && req.body.multiplicador);
      payload.stage = Math.max(1, Math.min(3, parseInt((req.body && req.body.stage) || 1, 10) || 1));
      payload.palavra = String((req.body && req.body.palavra) || "PALAVRA");
    } else if (action === "timeout") {
      payload.palavra = String((req.body && req.body.palavra) || "Ninguém acertou");
    } else if (action === "ranking") {
      const fake = [
        { user: "top1", nickname: "Top 1", avatar: "", pontos: 240 },
        { user: "top2", nickname: "Top 2", avatar: "", pontos: 180 },
        { user: "top3", nickname: "Top 3", avatar: "", pontos: 150 },
        { user: "top4", nickname: "Top 4", avatar: "", pontos: 95 },
        { user: "top5", nickname: "Top 5", avatar: "", pontos: 60 },
      ];
      payload.weekly = fake;
    } else {
      logStructuredEvent(tenant, { category: "notice", level: "warning", event: "tres.test.rejected", game: "tres",
        trace_id: traceId, code: "TRES_TEST_ACTION_INVALID", message: "Ação de teste visual de 3 Dicas inválida.",
        details: { action: action.slice(0, 32) } });
      return res.json({ success: false, error: "Ação de teste inválida", trace_id: traceId });
    }

    broadcastToClients(tenant.browserClients, payload);
    logStructuredEvent(tenant, { category: "game", level: "info", event: "tres.test.sent", game: "tres",
      trace_id: traceId, message: "Teste visual de 3 Dicas enviado à sobreposição.",
      details: { action, stage: payload.stage || null, kind: payload.kind || null } });
    res.json({ success: true, trace_id: traceId });
  });
};
