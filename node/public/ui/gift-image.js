/* Resolutor compartilhado dos ícones locais do catálogo de presentes. */
(function exposeGiftImageResolver(global) {
  function cleanPath(value) {
    let path = String(value || "").trim();
    if (!path) return "";
    if (/^https?:\/\//i.test(path)) return path;
    path = path.replace(/\\/g, "/").replace(/^\/+/, "");
    path = path.replace(/^gift-images\//i, "");
    if (!path || path.split("/").some((part) => part === ".." || part === ".")) return "";
    return "/gift-images/" + path.split("/").map(encodeURIComponent).join("/");
  }

  function url(gift, ...maps) {
    const item = gift && typeof gift === "object" ? gift : null;
    const keys = item
      ? [item.id, item.gift_id, item.name, item.name_en, item.name_pt, item.gift_name]
      : [gift];
    const direct = item ? [item.icon_local] : [];
    for (const value of direct) {
      const resolved = cleanPath(value);
      if (resolved) return resolved;
    }
    for (const map of maps) {
      if (!map || typeof map !== "object") continue;
      for (const key of keys) {
        if (key == null || key === "") continue;
        const resolved = cleanPath(map[String(key)]);
        if (resolved) return resolved;
      }
    }
    const numericId = keys.find((key) => /^\d+$/.test(String(key || "")));
    if (numericId) return cleanPath(String(numericId) + ".webp");
    return "";
  }

  function fallback(image, gift) {
    if (!image || image.dataset.giftIdFallbackTried === "true") return false;
    const id = gift && typeof gift === "object" ? (gift.id || gift.gift_id) : gift;
    if (!/^\d+$/.test(String(id || ""))) return false;
    const candidate = cleanPath(String(id) + ".webp");
    if (!candidate || image.src === new URL(candidate, global.location.href).href) return false;
    image.dataset.giftIdFallbackTried = "true";
    image.src = candidate;
    return true;
  }

  global.TikPlayGiftImages = Object.freeze({ url, fallback });
})(window);
