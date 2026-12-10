module.exports = function registerCacaRoutes(app, {
  db,
  auth,
  tenants,
  getTenant,
  requireFeature,
  liveOnline,
  daemonSend,
  broadcastToClients,
}) {
  app.post("/api/caca/start", auth.requireAuth, requireFeature("caca"), (req, res) => {
    if (!liveOnline(tenants.get(req.user.id))) {
      return res.json({ success: false, error: "Live offline — conecte a live antes de iniciar o Caça Palavras" });
    }
    const count = Math.max(4, Math.min(16, parseInt((req.body && req.body.count), 10) || 10));
    const ok = daemonSend({ cmd: "caca_start", tenant_id: req.user.id, count });
    if (!ok) return res.json({ success: false, error: "Servico Python indisponivel" });
    res.json({ success: true });
  });

  app.post("/api/caca/stop", auth.requireAuth, (req, res) => {
    const ok = daemonSend({ cmd: "caca_stop", tenant_id: req.user.id });
    if (!ok) return res.json({ success: false, error: "Servico Python indisponivel" });
    res.json({ success: true });
  });

  app.post("/api/caca/config", auth.requireAuth, (req, res) => {
    const prefix = (req.body && typeof req.body.prefix === "string") ? req.body.prefix.trim().slice(0, 8) : "";
    const answerMode = ["word", "coordinates", "both"].includes(req.body && req.body.answer_mode) ? req.body.answer_mode : "both";
    const tenant = getTenant(req.user.id);
    const currentConfig = db.getCacaConfig(req.user.id);
    const showRanking = req.body && req.body.show_ranking !== undefined
      ? req.body.show_ranking === true
      : currentConfig.show_ranking;
    const display = req.body && req.body.display !== undefined ? req.body.display : currentConfig.display;
    let saved;
    try {
      saved = db.saveCacaConfig(req.user.id, { ...currentConfig, prefix, answer_mode: answerMode, show_ranking: showRanking, display });
    } catch (e) {
      return res.json({ success: false, error: e.message });
    }
    const ok = daemonSend({ cmd: "caca_config", tenant_id: req.user.id, prefix, answer_mode: answerMode, show_ranking: saved.show_ranking });
    if (!ok) return res.json({ success: false, error: "Servico Python indisponivel" });
    const cacaState = tenant.cacaState || { type: "caca_state", active: false, size: 10, board: [], words: [], found_count: 0, total: 0, finished: false };
    tenant.cacaState = { ...cacaState, answer_mode: answerMode, show_ranking: saved.show_ranking, display: saved.display };
    broadcastToClients(tenant.browserClients, tenant.cacaState);
    res.json({ success: true, ...saved });
  });

  app.get("/api/caca/config", auth.requireAuth, (req, res) => {
    res.json({ success: true, ...db.getCacaConfig(req.user.id) });
  });

  app.post("/api/caca/reveal", auth.requireAuth, (req, res) => {
    const start = String((req.body && req.body.start) || "").trim();
    const end = String((req.body && req.body.end) || "").trim();
    if (!start || !end) return res.json({ success: false, error: "start e end obrigatorios" });
    const ok = daemonSend({ cmd: "caca_reveal", tenant_id: req.user.id, start, end });
    if (!ok) return res.json({ success: false, error: "Servico Python indisponivel" });
    res.json({ success: true });
  });

  app.get("/api/caca/state", auth.requireAuth, (req, res) => {
    const tid = req.user.id;
    const tenant = tenants.get(tid);
    const st = (tenant && tenant.cacaState) || { active: false, size: 10, board: [], words: [], found_count: 0, total: 0, finished: false };
    const config = db.getCacaConfig(tid);
    res.json({ success: true, ...st, answer_mode: config.answer_mode, show_ranking: config.show_ranking, display: config.display });
  });

  app.get("/api/caca/weekly", auth.requireAuth, (req, res) => {
    const weekly = db.getCacaWeekly(req.user.id, 10);
    res.json({ success: true, weekly });
  });
};
