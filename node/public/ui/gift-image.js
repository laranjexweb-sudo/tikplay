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
    const direct = item ? [item.icon_local] : [];
    for (const value of direct) {
      const resolved = cleanPath(value);
      if (resolved) return resolved;
    }

    // ID-first precisa valer entre todos os mapas, não só dentro de cada mapa:
    // um nome duplicado (ex.: "Heart") nunca deve vencer um ID disponível
    // em outro mapa consultado depois.
    const idKeys = item ? [item.id, item.gift_id] : (/^\d+$/.test(String(gift || "")) ? [gift] : []);
    const nameKeys = item
      ? [item.name, item.name_en, item.name_pt, item.gift_name]
      : [gift];
    for (const key of idKeys) {
      if (key == null || key === "") continue;
      for (const map of maps) {
        if (!map || typeof map !== "object") continue;
        const resolved = cleanPath(map[String(key)]);
        if (resolved) return resolved;
      }
    }
    for (const key of nameKeys) {
      if (key == null || key === "") continue;
      for (const map of maps) {
        if (!map || typeof map !== "object") continue;
        const resolved = cleanPath(map[String(key)]);
        if (resolved) return resolved;
      }
    }
    return "";
  }

  global.TikPlayGiftImages = Object.freeze({ url });
})(window);
