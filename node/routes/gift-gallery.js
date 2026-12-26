"use strict";

module.exports = function registerGiftGalleryRoutes(app, { db, auth, getTenant, giftGallery, broadcastOverlayEvent, logStructuredEvent }) {
  function activeUser(req, res) {
    const user = db.getUserById(req.user.id);
    if (!user || user.status !== "active") {
      res.status(401).json({ success: false, error: "Conta inválida" });
      return null;
    }
    return user;
  }

  app.get("/api/gift-gallery", auth.requireAuth, (req, res) => {
    const user = activeUser(req, res);
    if (!user) return;
    const tenant = getTenant(user.id);
    const current = giftGallery.snapshot(tenant);
    res.set("Cache-Control", "no-store");
    return res.json({ success: true, ...current });
  });

  app.post("/api/gift-gallery/settings", auth.requireAuth, (req, res) => {
    const user = activeUser(req, res);
    if (!user) return;
    const settings = db.saveGiftGallerySettings(user.id, req.body?.settings || {});
    const tenant = getTenant(user.id);
    const payload = { type: "gift_gallery_settings", settings };
    broadcastOverlayEvent(tenant, payload);
    logStructuredEvent?.(tenant, { category: "game", level: "info", event: "gift_gallery.settings.saved",
      code: "GIFT_GALLERY_SETTINGS_SAVED", message: "Configurações da Galeria de Presentes salvas." });
    return res.json({ success: true, settings });
  });

};
