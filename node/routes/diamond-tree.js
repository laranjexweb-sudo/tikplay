"use strict";

module.exports = function registerDiamondTreeRoutes(app, { db, auth, getTenant, logStructuredEvent, broadcastOverlayEvent }) {
  app.get("/api/diamond-tree/settings", auth.requireAuth, (req, res) => {
    const user = db.getUserById(req.user.id);
    if (!user || user.status !== "active") return res.status(401).json({ success: false, error: "Conta inválida" });
    res.set("Cache-Control", "no-store");
    res.json({ success: true, settings: db.getDiamondTreeSettings(user.id) });
  });

  app.post("/api/diamond-tree/settings", auth.requireAuth, (req, res) => {
    const user = db.getUserById(req.user.id);
    if (!user || user.status !== "active") return res.status(401).json({ success: false, error: "Conta inválida" });
    const raw = req.body?.diamonds_per_light;
    const value = typeof raw === "number" ? raw : Number(String(raw ?? ""));
    if (!Number.isSafeInteger(value) || value < 1 || value > 1000000) {
      return res.status(400).json({ success: false, error: "Informe uma meta entre 1 e 1.000.000 de diamantes." });
    }
    let current;
    try { current = db.getDiamondTreeSettings(user.id); } catch {
      return res.status(500).json({ success: false, error: "Não foi possível carregar as configurações da árvore." });
    }
    const rawSleighMinimum = req.body?.sleigh_min_diamonds ?? current.sleigh_min_diamonds;
    const sleighMinimum = typeof rawSleighMinimum === "number" ? rawSleighMinimum : Number(String(rawSleighMinimum ?? ""));
    if (!Number.isSafeInteger(sleighMinimum) || sleighMinimum < 1 || sleighMinimum > 1000000) {
      return res.status(400).json({ success: false, error: "Informe um mínimo para o trenó entre 1 e 1.000.000 de diamantes." });
    }
    try {
      const settings = db.saveDiamondTreeSettings(user.id, value, sleighMinimum);
      broadcastOverlayEvent?.(getTenant(req.user.id), {
        type: "diamond_tree_settings", diamonds_per_light: settings.diamonds_per_light,
        sleigh_min_diamonds: settings.sleigh_min_diamonds,
      });
      logStructuredEvent?.(getTenant(req.user.id), {
        category: "game", level: "info", event: "diamond_tree.settings.saved",
        code: "DIAMOND_TREE_SETTINGS_SAVED", message: "Meta da Árvore dos Presentes salva.",
        details: { diamonds_per_light: settings.diamonds_per_light, sleigh_min_diamonds: settings.sleigh_min_diamonds },
      });
      return res.json({ success: true, settings });
    } catch {
      return res.status(500).json({ success: false, error: "Não foi possível salvar a meta da árvore." });
    }
  });
};
