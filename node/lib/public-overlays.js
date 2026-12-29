const crypto = require("crypto");
const { normalizeLiveLeagueSettings, publicLiveLeagueState } = require("./live-league-overlay-settings");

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
  "gift-gallery": "/overlays/gift-gallery/overlay.html",
  "live-league": "/overlays/live-league/overlay.html",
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

function publicGiftGallerySettings(raw = {}) {
  const item = raw && typeof raw === "object" ? raw : {};
  return {
    visual_theme: ["orbita", "geek_hud", "geek_arcade"].includes(String(item.visual_theme || ""))
      ? String(item.visual_theme) : "orbita",
    display_mode: ["normal", "compact"].includes(String(item.display_mode || "")) ? String(item.display_mode) : "normal",
    enabled: item.enabled !== false,
    gifts_per_page: Math.max(1, Math.min(5, Math.floor(Number(item.gifts_per_page) || 5))),
    rotation_seconds: Math.max(3, Math.min(30, Number(item.rotation_seconds) || 6.5)),
    compact_rotation_seconds: Math.max(2, Math.min(30, Number(item.compact_rotation_seconds) || 4)),
    compact_scale: Math.max(50, Math.min(100, Math.floor(Number(item.compact_scale) || 85))),
    compact_show_remaining: item.compact_show_remaining !== false,
    compact_show_progress: item.compact_show_progress !== false,
    celebration_seconds: Math.max(1, Math.min(8, Number(item.celebration_seconds) || 3)),
    finale_seconds: Math.max(2, Math.min(12, Number(item.finale_seconds) || 5.1)),
    show_names: item.show_names !== false,
    show_meter: item.show_meter !== false,
    show_participant_photo: item.show_participant_photo !== false,
    celebration_enabled: item.celebration_enabled !== false,
    finale_enabled: item.finale_enabled !== false,
    particles_enabled: item.particles_enabled !== false,
    show_diamonds: item.show_diamonds === true,
    hide_after_complete: item.hide_after_complete === true,
  };
}

function publicOverlayPayload(overlayId, message = {}) {
  const type = String(message.type || "");
  if (overlayId === "live-league" && type === "live_league_settings") {
    const settings = message.settings && typeof message.settings === "object" ? message.settings : {};
    return { type, settings: normalizeLiveLeagueSettings(settings, settings.updated_at) };
  }
  if (overlayId === "live-league" && type === "live_league_state") {
    return { type, state: publicLiveLeagueState(message.state) };
  }
  if (overlayId === "gift-gallery") {
    if (type === "gift_gallery_state") {
      const state = message.state && typeof message.state === "object" ? message.state : message;
      const gifts = (Array.isArray(state.gifts) ? state.gifts : []).slice(0, 500).map(item => {
        const image = String(item.image || "");
        return {
          gift_id: String(item.gift_id || "").slice(0, 80),
          name: String(item.name || "Presente").slice(0, 100),
          image: /^\/gift-images\/[a-zA-Z0-9_.-]{1,120}$/.test(image) ? image : "",
          diamonds: Math.max(0, Math.floor(Number(item.diamonds) || 0)),
          lit: item.lit === true,
            illuminated_by: item.lit === true && item.illuminated_by && typeof item.illuminated_by === "object"
              ? { nickname: String(item.illuminated_by.nickname || "Participante").slice(0, 100),
                avatar: /^https?:\/\//i.test(String(item.illuminated_by.avatar || ""))
                  ? String(item.illuminated_by.avatar).slice(0, 500) : "" }
              : null,
        };
      }).filter(item => item.gift_id);
      const illuminated = gifts.filter(item => item.lit).length;
      return { type, state: { room_id: String(state.room_id || "").slice(0, 128),
        cycle_id: String(state.cycle_id || "unknown").slice(0, 100), total: gifts.length,
        illuminated, remaining: Math.max(0, gifts.length - illuminated),
        progress: gifts.length ? Math.round(illuminated * 100 / gifts.length) : 0,
        gifts, updated_at: Math.max(0, Number(state.updated_at) || 0) } };
    }
    if (type === "gift_gallery_illuminated") {
      return { type, event_id: String(message.event_id || "").slice(0, 100),
        trace_id: String(message.trace_id || "").slice(0, 100),
        room_id: String(message.room_id || "").slice(0, 128), cycle_id: String(message.cycle_id || "").slice(0, 100),
        gift_id: String(message.gift_id || "").slice(0, 80), gift_name: String(message.gift_name || "Presente").slice(0, 100),
        nickname: String(message.nickname || "Participante").slice(0, 100),
        avatar: /^https?:\/\//i.test(String(message.avatar || "")) ? String(message.avatar).slice(0, 500) : "",
        illuminated: Math.max(0, Number(message.illuminated) || 0), total: Math.max(0, Number(message.total) || 0),
        completed: message.completed === true };
    }
    if (type === "gift_gallery_settings") return { type, settings: publicGiftGallerySettings(message.settings) };
  }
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
