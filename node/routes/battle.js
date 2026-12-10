module.exports = function registerBattleRoutes(app, {
  db,
  auth,
  tenants,
  requireFeature,
  liveOnline,
  daemonSend,
  broadcastToClients,
}) {
  app.get("/api/battle/state", auth.requireAuth, (req, res) => {
    const tid = req.user.id;
    const tenant = tenants.get(tid);
    const battle = (tenant && tenant.gameState && tenant.gameState.battle) || { active: false, duration: 180, remaining: 0, leaders: null };
    const ranking = db.getBattlePlayers(tid, 8);
    res.json({ success: true, battle, ranking });
  });

  app.get("/api/battle/ranking", auth.requireAuth, (req, res) => {
    const tid = req.user.id;
    res.json({ success: true, ranking: db.getBattlePlayers(tid, 8) });
  });

  app.post("/api/battle/start", auth.requireAuth, requireFeature("batalha"), (req, res) => {
    if (!liveOnline(tenants.get(req.user.id))) {
      return res.json({ success: false, error: "Live offline — conecte a live antes de iniciar a BATALHA" });
    }
    const duration = Math.max(10, Math.min(600, parseInt((req.body && req.body.duration), 10) || 180));
    const ok = daemonSend({ cmd: "battle_start", tenant_id: req.user.id, duration });
    if (!ok) return res.json({ success: false, error: "Servico Python indisponivel" });
    res.json({ success: true, duration });
  });

  app.post("/api/battle/stop", auth.requireAuth, (req, res) => {
    const ok = daemonSend({ cmd: "battle_stop", tenant_id: req.user.id });
    if (!ok) return res.json({ success: false, error: "Servico Python indisponivel" });
    res.json({ success: true });
  });

  app.post("/api/battle/reset", auth.requireAuth, (req, res) => {
    db.resetBattle(req.user.id);
    const tenant = tenants.get(req.user.id);
    if (tenant) broadcastToClients(tenant.browserClients, { type: "battle_reset" });
    res.json({ success: true });
  });

  app.get("/api/battle/weekly", auth.requireAuth, (req, res) => {
    res.json({ success: true, weekly: db.getBattleWeeklyWinners(req.user.id, 5) });
  });

  app.get("/api/battle/history", auth.requireAuth, (req, res) => {
    res.json({
      success: true,
      ...db.getBattleHistory(req.user.id, {
        page: req.query.page,
        pageSize: req.query.pageSize,
        search: req.query.search,
        from: req.query.from,
        to: req.query.to,
        room: req.query.room,
      }),
    });
  });

  app.get("/api/battle/report", auth.requireAuth, (req, res) => {
    const roomId = String(req.query.room_id || "").trim();
    if (!roomId) return res.json({ success: false, error: "room_id obrigatorio" });
    res.json({ success: true, report: db.getBattleReport(req.user.id, roomId) });
  });

  app.get("/api/battle/live-ranking", auth.requireAuth, (req, res) => {
    const tid = req.user.id;
    const tenant = tenants.get(tid);
    const liveRoom = (tenant && tenant.currentStatus && tenant.currentStatus.room_id) || "";
    if (!liveRoom) return res.json({ success: true, live_room_id: "", ranking: { taps: [], coins: [] } });
    res.json({ success: true, live_room_id: liveRoom, ranking: db.getBattleLiveRanking(tid, liveRoom, 10) });
  });
};
