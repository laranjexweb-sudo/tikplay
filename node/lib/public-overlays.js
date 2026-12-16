const crypto = require("crypto");

const OVERLAY_IDS = Object.freeze({
  "likes-v2": "/overlays/likes/v2/overlay.html",
  "likes-v3": "/overlays/likes/v3/overlay.html",
  "likes-fountain": "/overlays/likes/fountain/overlay.html",
  "likes-christmas": "/overlays/likes/christmas/overlay.html",
  "gifts-v3": "/overlays/gifts/v3/overlay.html",
  "gifts-v4": "/overlays/gifts/v4/overlay.html",
  "presenter-level": "/overlays/presenter-level/overlay.html",
  "presenter-level-v2": "/overlays/presenter-level/overlay-new.html",
  "diamond-tree": "/overlays/diamond-tree/overlay.html",
  "diamond-tree-progress": "/overlays/diamond-tree/progress.html",
});

function encryptionKey() {
  return crypto.createHash("sha256").update(String(process.env.OVERLAY_LINK_ENCRYPTION_SECRET || process.env.JWT_SECRET || "tikplay-local-overlay-key-change-me")).digest();
}

function hashCredential(token) {
  return crypto.createHash("sha256").update(String(token)).digest("hex");
}

function encryptCredential(token) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", encryptionKey(), iv);
  const ciphertext = Buffer.concat([cipher.update(String(token), "utf8"), cipher.final()]);
  return [iv.toString("base64url"), cipher.getAuthTag().toString("base64url"), ciphertext.toString("base64url")].join(".");
}

function decryptCredential(value) {
  const [iv, tag, ciphertext] = String(value || "").split(".");
  if (!iv || !tag || !ciphertext) throw new Error("Credencial de overlay indisponível");
  const decipher = crypto.createDecipheriv("aes-256-gcm", encryptionKey(), Buffer.from(iv, "base64url"));
  decipher.setAuthTag(Buffer.from(tag, "base64url"));
  return Buffer.concat([decipher.update(Buffer.from(ciphertext, "base64url")), decipher.final()]).toString("utf8");
}

function createCredential() {
  return crypto.randomBytes(32).toString("base64url");
}

function publicViewer(item = {}) {
  return {
    user: String(item.user || item.username || "").slice(0, 80),
    nickname: String(item.nickname || item.user || item.username || "Usuário").slice(0, 100),
    avatar: String(item.avatar || item.avatar_url || item.profile_picture || "").slice(0, 500),
  };
}

function publicOverlayPayload(overlayId, message = {}) {
  const type = String(message.type || "");
  if (overlayId === "likes-christmas") {
    if (type === "likes_ranking") {
      const clean = list => (Array.isArray(list) ? list : []).slice(0, 10).map(item => ({
        user_id: String(item.user_id || "").slice(0, 100),
        user: String(item.user || item.username || "").slice(0, 80),
        nickname: String(item.nickname || item.user || item.username || "Usuário").slice(0, 100),
        avatar: String(item.avatar || "").slice(0, 500),
        likes: Math.max(0, Number(item.likes) || 0),
      }));
      return { type, ranking: clean(message.ranking_all || message.likes_ranking_all || message.ranking) };
    }
    if (type === "likes_christmas_activity") {
      const item = message.activity || message;
      return {
        type,
        activity: {
          event_id: String(item.event_id || "").slice(0, 200),
          user_id: String(item.user_id || "").slice(0, 100),
          user: String(item.user || "").slice(0, 80),
          nickname: String(item.nickname || item.user || "Visitante").slice(0, 100),
          avatar: String(item.avatar || "").slice(0, 500),
          like_count: Math.max(1, Number(item.like_count ?? item.count) || 1),
        },
      };
    }
    if (type === "likes_christmas_settings") return { type, settings: message.settings || {} };
  }
  if (["likes-v2", "likes-v3"].includes(overlayId)) {
    if (type === "likes_ranking") {
      const clean = list => (Array.isArray(list) ? list : []).slice(0, 10).map(item => ({
        ...publicViewer(item), likes: Math.max(0, Number(item.likes) || 0),
      }));
      return { type, ranking: clean(message.ranking), ranking_all: clean(message.ranking_all || message.likes_ranking_all || message.ranking) };
    }
    if (type === "likes_overlay_layout" && message.version === overlayId.slice(-2)) return { type, version: message.version, layout: message.layout };
  }
  if (overlayId === "likes-fountain") {
    if (type === "likes_activity") {
      const item = message.activity || message;
      return { type, activity: { ...publicViewer(item), like_count: Math.max(1, Number(item.like_count ?? item.count) || 1), count: Math.max(1, Number(item.count ?? item.like_count) || 1) } };
    }
    if (type === "likes_overlay_layout" && message.version === "v3") return { type, version: "v3", layout: message.layout };
  }
  if (["gifts-v3", "gifts-v4"].includes(overlayId)) {
    const layoutType = overlayId === "gifts-v4" ? "gift_ranking_vertical_layout" : "gift_ranking_layout";
    if (type === layoutType) return { type, layout: message.layout };
    if (type === "status") return { type, state: String(message.state || ""), room_id: String(message.room_id || "") };
    if (type === "gift_event") {
      const item = message.event || message;
      return { type, event: { ...publicViewer(item), gift_name: String(item.gift_name || item.gift || "Presente").slice(0, 100), count: Math.max(1, Number(item.count || item.repeat_count) || 1), value: Math.max(0, Number(item.value || item.diamond_count) || 0) } };
    }
  }
  if (["presenter-level", "presenter-level-v2"].includes(overlayId)) {
    const layoutType = overlayId === "presenter-level-v2" ? "presenter_level_v2_layout" : "presenter_level_layout";
    if (type === layoutType) return { type, layout: message.layout };
    if (type === "level_up" && ["gifter", "fanclub"].includes(message.axis)) return {
      type, axis: message.axis, before: Number(message.before) || 0, after: Number(message.after) || 0,
      ...publicViewer(message),
    };
  }
  if (["diamond-tree", "diamond-tree-progress"].includes(overlayId) && type === "diamond_tree_reset") {
    return {
      type: "reset",
      diamonds_per_light: Math.max(1, Math.floor(Number(message.diamonds_per_light) || 500)),
      sleigh_min_diamonds: Math.max(1, Math.floor(Number(message.sleigh_min_diamonds) || 500)),
    };
  }
  if (["diamond-tree", "diamond-tree-progress"].includes(overlayId) && type === "diamond_tree_settings") {
    return {
      type: "settings",
      diamonds_per_light: Math.max(1, Math.floor(Number(message.diamonds_per_light) || 500)),
      sleigh_min_diamonds: Math.max(1, Math.floor(Number(message.sleigh_min_diamonds) || 500)),
    };
  }
  if (["diamond-tree", "diamond-tree-progress"].includes(overlayId) && type === "gift_event") {
    const viewer = publicViewer(message);
    const image = String(message.image || "");
    return {
      type: "gift",
      id: String(message.event_id || "").slice(0, 200),
      giftId: String(message.gift_id || "").slice(0, 80),
      giftName: String(message.gift || message.gift_name || "Presente").slice(0, 100),
      user: viewer.nickname || viewer.user || "Visitante",
      diamonds: Math.max(0, Math.floor(Number(message.diamond_count) || 0)),
      quantity: Math.max(1, Math.floor(Number(message.repeat_count) || 1)),
      image: /^\/gift-images\/[a-zA-Z0-9_.-]{1,120}$/.test(image) ? image : "",
    };
  }
  if (overlayId === "diamond-tree" && type === "diamond_tree_gift_image") {
    const image = String(message.image || "");
    if (!/^\/gift-images\/[a-zA-Z0-9_.-]{1,120}$/.test(image)) return null;
    return {
      type: "gift_image",
      giftId: String(message.gift_id || "").slice(0, 80),
      giftName: String(message.gift_name || "Presente").slice(0, 100),
      image,
    };
  }
  return null;
}

function broadcastOverlayEvent(tenant, message) {
  if (!tenant || !tenant.overlayClients) return;
  for (const [overlayId, clients] of tenant.overlayClients) {
    const payload = publicOverlayPayload(overlayId, message);
    if (!payload) continue;
    const data = JSON.stringify(payload);
    for (let index = clients.length - 1; index >= 0; index -= 1) {
      try { clients[index].send(data); } catch { clients.splice(index, 1); }
    }
  }
}

module.exports = { OVERLAY_IDS, hashCredential, encryptCredential, decryptCredential, createCredential, publicOverlayPayload, broadcastOverlayEvent };
