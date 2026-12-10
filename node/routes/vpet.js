module.exports = function registerVpetRoutes(app, {
  db,
  auth,
  tenants,
  requireFeature,
  liveOnline,
  daemonSend,
}) {
  app.post("/api/vpet/start", auth.requireAuth, requireFeature("bichinho"), (req, res) => {
    const tenant = tenants.get(req.user.id);
    if (!liveOnline(tenant)) {
      return res.json({ success: false, error: "Live offline — conecte a live antes de ativar o Bichinho" });
    }
    const ok = daemonSend({ cmd: "vpet_start", tenant_id: req.user.id });
    if (!ok) return res.json({ success: false, error: "Servico Python indisponivel" });
    res.json({ success: true });
  });

  app.post("/api/vpet/stop", auth.requireAuth, (req, res) => {
    const ok = daemonSend({ cmd: "vpet_stop", tenant_id: req.user.id });
    if (!ok) return res.json({ success: false, error: "Servico Python indisponivel" });
    res.json({ success: true });
  });

  app.post("/api/vpet/assistant_mode", auth.requireAuth, (req, res) => {
    const ok = daemonSend({ cmd: "vpet_assistant_mode", tenant_id: req.user.id, enabled: !!req.body.enabled });
    if (!ok) return res.json({ success: false, error: "Servico Python indisponivel" });
    res.json({ success: true });
  });

  app.post("/api/vpet/battle/start", auth.requireAuth, (req, res) => {
    const tenant = tenants.get(req.user.id);
    if (!liveOnline(tenant)) {
      return res.json({ success: false, error: "Live offline — conecte a live antes de invocar o boss" });
    }
    const vs = (tenant && tenant.vpetState) || null;
    if (!vs || !vs.active) {
      return res.json({ success: false, error: "Ative o Bichinho primeiro (aba Bichinho)" });
    }
    if ((vs.level || 0) < 1) {
      return res.json({ success: false, error: "O ovo ainda não chocou — use #chocar ou envie presentes" });
    }
    const bs = (vs.battle && vs.battle.state) || "idle";
    if (bs === "fight" || bs === "countdown") {
      return res.json({ success: false, error: "Já há uma batalha em andamento" });
    }
    if ((vs.batalhas_disponiveis || 0) < 1) {
      return res.json({ success: false, error: "Nenhuma batalha na mochila — aguarde o 15 min acumular ou use !abrirportal" });
    }
    const ok = daemonSend({ cmd: "vpet_battle_start", tenant_id: req.user.id });
    if (!ok) return res.json({ success: false, error: "Servico Python indisponivel" });
    res.json({ success: true });
  });

  app.get("/api/vpet/state", auth.requireAuth, (req, res) => {
    const tid = req.user.id;
    const tenant = tenants.get(tid);
    let st = (tenant && tenant.vpetState) || null;
    if (!st) {
      try { st = db.getVpetState(tid); } catch {}
    }
    if (!st) {
      st = { active: false, phase: "ovo-estelar", level: 0, hunger: 100, energy: 100, xp: 0, hatch_points: 0, hatch_need: 1000, batalhas_disponiveis: 0, bag_max: 3, battle_wins: 0, anim: "idle", hatched: false, battle: { state: "idle", boss_name: "", boss_hp: 0, boss_max_hp: 0, timer: 0, next_in: 900 } };
    }
    res.json({ success: true, ...st });
  });
};
