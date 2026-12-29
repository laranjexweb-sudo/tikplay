const {
  OVERLAY_IDS, hashCredential, encryptCredential, decryptCredential, createCredential,
} = require("../lib/public-overlays");

module.exports = function registerPublicOverlayRoutes(app, { db, auth, getTenant, diamondTree, liveLikesState, giftGallery }) {
  function credentialForTenant(tenantId) {
    let record = db.getOverlayCredentialByTenant(tenantId);
    if (record) {
      try { return { record, token: decryptCredential(record.token_ciphertext) }; }
      catch { throw new Error("Não foi possível recuperar os links salvos. A chave de cifragem mudou; renove os links para continuar."); }
    }
    const token = createCredential();
    record = db.saveOverlayCredential({ tenantId, tokenHash: hashCredential(token), tokenCiphertext: encryptCredential(token) });
    return { record, token };
  }

  function linksFor(req, token) {
    const forwardedProto = String(req.headers["x-forwarded-proto"] || "").split(",")[0].trim();
    const origin = `${forwardedProto === "https" ? "https" : req.protocol}://${req.get("host")}`;
    return Object.fromEntries(Object.entries(OVERLAY_IDS).map(([id, pathname]) => {
      const url = new URL(pathname, origin);
      url.searchParams.set("key", token);
      return [id, url.href];
    }));
  }

  app.get("/api/overlay-links", auth.requireAuth, (req, res) => {
    const user = db.getUserById(req.user.id);
    if (!user || user.status !== "active") return res.status(401).json({ success: false, error: "Conta inválida" });
    let credential;
    try { credential = credentialForTenant(user.id); }
    catch (error) { return res.status(503).json({ success: false, error: error.message }); }
    const { record, token } = credential;
    res.set("Cache-Control", "no-store");
    res.json({ success: true, links: linksFor(req, token), migration_notice_pending: !record.notice_ack_at });
  });

  app.post("/api/overlay-links/ack", auth.requireAuth, (req, res) => {
    db.acknowledgeOverlayLinkMigration(req.user.id);
    res.json({ success: true });
  });

  app.post("/api/overlay-links/rotate", auth.requireAuth, (req, res) => {
    const user = db.getUserById(req.user.id);
    if (!user || user.status !== "active") return res.status(401).json({ success: false, error: "Conta inválida" });
    const token = createCredential();
    const record = db.saveOverlayCredential({ tenantId: user.id, tokenHash: hashCredential(token), tokenCiphertext: encryptCredential(token) });
    const tenant = getTenant(user.id);
    for (const clients of tenant.overlayClients?.values() || []) {
      for (const client of clients.slice()) { try { client.close(1008, "link renovado"); } catch {} }
      clients.length = 0;
    }
    res.set("Cache-Control", "no-store");
    res.json({ success: true, links: linksFor(req, token), migration_notice_pending: !record.notice_ack_at });
  });

  app.get("/api/public-overlays/:overlayId/snapshot", (req, res) => {
    const overlayId = String(req.params.overlayId || "");
    if (!Object.hasOwn(OVERLAY_IDS, overlayId)) return res.status(404).json({ success: false, error: "Sobreposição inválida" });
    const token = String(req.query.key || "");
    if (token.length < 32 || token.length > 100) return res.status(401).json({ success: false, error: "Link inválido" });
    const credential = db.getOverlayCredentialByHash(hashCredential(token));
    const user = credential && db.getUserById(credential.tenant_id);
    if (!credential || !user || user.status !== "active") return res.status(401).json({ success: false, error: "Link indisponível" });
    const tenant = getTenant(user.id);
    let payload = { success: true };
    if (overlayId === "likes-christmas") {
      const clean = (liveLikesState.ranking(tenant, 10) || [])
        .map(item => ({
          user_id: String(item.user_id || "").slice(0, 100), user: String(item.user || "").slice(0, 80),
          nickname: String(item.nickname || item.user || "Usuário").slice(0, 100),
          avatar: String(item.avatar || "").slice(0, 500), likes: Math.max(0, Number(item.likes) || 0),
        }));
      payload = {
        success: true,
        ranking: clean,
        settings: db.getLikesChristmasOverlaySettings(user.id),
        recent_like_buckets: liveLikesState.recentLikeActivityBuckets(tenant),
      };
    } else if (overlayId === "likes-v2" || overlayId === "likes-v3") {
      const version = overlayId.slice(-2);
      const clean = list => (Array.isArray(list) ? list : []).slice(0, 10).map(item => ({
        user: String(item.user || item.username || "").slice(0, 80), nickname: String(item.nickname || item.user || item.username || "Usuário").slice(0, 100),
        avatar: String(item.avatar || "").slice(0, 500), likes: Math.max(0, Number(item.likes) || 0),
      }));
      const ranking = clean(tenant.gameState.likes_ranking || []);
      payload = { success: true, ranking, ranking_all: clean(tenant.gameState.likes_ranking_all || ranking), layout: db.getLikesOverlayLayout(user.id, version) };
    } else if (overlayId === "likes-fountain") {
      payload = { success: true, layout: db.getLikesOverlayLayout(user.id, "v3") };
    } else if (overlayId === "presenter-level") {
      payload = { success: true, layout: db.getPresenterLevelOverlayLayout(user.id) };
    } else if (overlayId === "presenter-level-v2") {
      payload = { success: true, layout: db.getPresenterLevelV2OverlayLayout(user.id) };
    } else if (overlayId === "diamond-tree" || overlayId === "diamond-tree-progress") {
      const activeRoom = tenant.sessionStarted ? String(tenant.currentRoomId || "") : "";
      const snapshot = diamondTree.snapshot(tenant, activeRoom);
      payload = { success: true, settings: snapshot.settings, state: snapshot.state };
    } else if (overlayId === "gift-gallery") {
      payload = { success: true, ...giftGallery.snapshot(tenant) };
    } else if (overlayId === "live-league") {
      const activeRoom = tenant.sessionStarted ? String(tenant.currentRoomId || "") : "";
      payload = { success: true, settings: db.getLiveLeagueOverlaySettings(user.id),
        live_state: db.getLiveLeagueOverlayState(user.id, activeRoom) };
    } else {
      const vertical = overlayId === "gifts-v4";
      const roomId = String(tenant.currentRoomId || "");
      let layout = vertical ? db.getGiftRankingVerticalOverlayLayout(user.id) : db.getGiftRankingOverlayLayout(user.id);
      if (vertical && !db.hasGiftRankingVerticalOverlayLayout(user.id)) layout = db.getGiftRankingOverlayLayout(user.id);
      const entries = roomId ? db.rankingInteractions({ tenantId: user.id, room_id: roomId, type: "gift", limit: vertical ? 6 : Number(layout.count) || 10 }).ranking : [];
      const events = roomId ? db.queryInteractions({ tenantId: user.id, room_id: roomId, type: "gift", limit: 200 }).events : [];
      const identities = new Map();
      for (const event of events) {
        if (event.user_id != null) identities.set(String(event.user_id), event);
        if (event.username) identities.set(String(event.username).toLowerCase(), event);
      }
      const ranking = entries.map(entry => {
        const identity = identities.get(String(entry.user_id)) || {};
        return { username: String(identity.username || "").slice(0, 80), nickname: String(identity.nickname || identity.username || "Usuário").slice(0, 100), avatar: String(identity.avatar || "").slice(0, 500), value_sum: Number(entry.value_sum) || 0 };
      });
      payload = { success: true, room_id: roomId, state: String(tenant.currentStatus?.state || ""), ranking, layout };
    }
    res.set("Cache-Control", "no-store");
    res.json(payload);
  });

  function attachWebSocket(ws, parsedUrl) {
    if (parsedUrl.pathname !== "/overlay-browser") return false;
    const overlayId = String(parsedUrl.searchParams.get("overlay") || "");
    const token = String(parsedUrl.searchParams.get("key") || "");
    if (!Object.hasOwn(OVERLAY_IDS, overlayId) || token.length < 32 || token.length > 100) {
      ws.close(1008, "link invalido");
      return true;
    }
    const credential = db.getOverlayCredentialByHash(hashCredential(token));
    const user = credential && db.getUserById(credential.tenant_id);
    if (!credential || !user || user.status !== "active") {
      ws.close(1008, "link indisponivel");
      return true;
    }
    const tenant = getTenant(user.id);
    if (!tenant.overlayClients) tenant.overlayClients = new Map();
    if (!tenant.overlayClients.has(overlayId)) tenant.overlayClients.set(overlayId, []);
    const clients = tenant.overlayClients.get(overlayId);
    clients.push(ws);
    ws.isAlive = true;
    ws.on("pong", () => { ws.isAlive = true; });
    ws.on("close", () => {
      const index = clients.indexOf(ws);
      if (index >= 0) clients.splice(index, 1);
    });
    ws.send(JSON.stringify({ type: "public_overlay_connected" }));
    return true;
  }

  return { attachWebSocket };
};
