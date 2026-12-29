(() => {
  const $ = (selector) => document.querySelector(selector);
  const params = new URLSearchParams(location.search);
  const key = params.get("key") || "";
  const demoMode = params.get("demo") === "1" && !key;
  const previewMode = demoMode && params.get("preview") === "1";
  const liveMode = !!key;
  if (liveMode) document.body.classList.add("live");
  if (previewMode) document.body.classList.add("preview-mode");

  const DEFAULT_SETTINGS = {
    visual_theme: "orbita",
    display_mode: "normal", compact_rotation_seconds: 4, compact_scale: 85,
    compact_show_remaining: true, compact_show_progress: true,
    enabled: true, gifts_per_page: 5, rotation_seconds: 6.5, celebration_seconds: 3,
    finale_seconds: 5.1, show_names: true, show_meter: true, show_participant_photo: true,
    celebration_enabled: true, finale_enabled: true, particles_enabled: true,
    show_diamonds: false, hide_after_complete: false,
  };
  let settings = { ...DEFAULT_SETTINGS };
  let state = null;
  let page = 0;
  let rotation = 0;
  let rotationSignature = "";
  let compactRotation = 0;
  let compactRotationSignature = "";
  let compactCurrentId = "";
  let compactPendingSignature = "";
  let compactLastIndex = 0;
  let compactEventSequence = 0;
  let activeTimer = 0;
  let activeEvent = null;
  let completeHideTimer = 0;
  let queue = [];
  let socket = null;
  let reconnectTimer = 0;
  let reconnectDelay = 1000;
  let pageGifts = new Map();
  let giftMap = {};
  let demoPerson = 0;

  function applyVisualTheme(theme) {
    const value = ["orbita", "geek_hud", "geek_arcade"].includes(String(theme || "")) ? String(theme) : "orbita";
    document.body.classList.remove("theme-orbita", "theme-geek-hud", "theme-geek-arcade");
    document.body.classList.add(value === "geek_hud" ? "theme-geek-hud"
      : value === "geek_arcade" ? "theme-geek-arcade" : "theme-orbita");
    const brand = $("header span");
    if (brand) brand.textContent = value === "geek_hud" ? "✦ GEEK HUD"
      : value === "geek_arcade" ? "✦ GEEK ARCADE" : "✦ ÓRBITA";
  }

  function cleanState(raw) {
    if (!raw || typeof raw !== "object") return null;
    const gifts = (Array.isArray(raw.gifts) ? raw.gifts : []).slice(0, 500).map((gift) => ({
      gift_id: String(gift.gift_id || gift.id || "").slice(0, 80),
      name: String(gift.name || "Presente").slice(0, 100),
      image: String(gift.image || gift.icon_local || "").slice(0, 300),
      diamonds: Math.max(0, Number(gift.diamonds) || 0),
      lit: gift.lit === true,
      illuminated_by: gift.lit === true && gift.illuminated_by && typeof gift.illuminated_by === "object"
        ? { nickname: String(gift.illuminated_by.nickname || "Participante").slice(0, 100),
          avatar: /^https?:\/\//i.test(String(gift.illuminated_by.avatar || ""))
            ? String(gift.illuminated_by.avatar).slice(0, 500) : "" }
        : null,
    })).filter((gift) => gift.gift_id);
    const illuminated = gifts.filter((gift) => gift.lit).length;
    return {
      room_id: String(raw.room_id || "").slice(0, 128),
      cycle_id: String(raw.cycle_id || "unknown").slice(0, 100),
      total: gifts.length, illuminated, remaining: Math.max(0, gifts.length - illuminated),
      progress: gifts.length ? Math.round(illuminated * 100 / gifts.length) : 0,
      gifts, updated_at: Number(raw.updated_at) || Date.now(),
    };
  }

  function imageUrl(gift) {
    // Live snapshots carry a validated local `image` path. The public overlay
    // does not load the authenticated catalog, so pass that path to the shared
    // resolver as its direct icon source.
    return window.TikPlayGiftImages?.url({ ...gift, icon_local: gift?.icon_local || gift?.image }, giftMap) || "";
  }

  function displayGiftName(gift) {
    const name = String(gift?.name_pt || gift?.name || "Presente");
    return window.TikPlayGiftNames?.toPortuguese(name) || name;
  }

  function updateGiftLabel(button, gift, giftName) {
    const diamonds = settings.show_diamonds ? Number(gift.diamonds || 0).toLocaleString("pt-BR") : "";
    const presenterName = String(gift.illuminated_by?.nickname || "").trim();
    const displayedName = gift.lit ? (presenterName || "Iluminado") : giftName;
    const showDisplayedName = gift.lit || settings.show_names;
    const signature = `${gift.lit ? 1 : 0}\u0000${showDisplayedName ? 1 : 0}\u0000${displayedName}\u0000${diamonds}`;
    let label = button.querySelector(".tile-label");
    if (label?.dataset.signature === signature) return;

    label = document.createElement("span");
    label.className = "tile-label";
    label.dataset.signature = signature;
    label.title = gift.lit && presenterName ? `Iluminado por ${presenterName}` : displayedName;
    const viewport = document.createElement("span");
    viewport.className = "tile-name-viewport";
    const track = document.createElement("span");
    track.className = "tile-name-track";
    const name = document.createElement("span");
    name.className = "tile-name";
    name.textContent = showDisplayedName ? displayedName : "";
    const duplicate = document.createElement("span");
    duplicate.className = "tile-name-duplicate";
    duplicate.setAttribute("aria-hidden", "true");
    duplicate.textContent = showDisplayedName ? displayedName : "";
    duplicate.hidden = true;
    track.append(name, duplicate);
    viewport.append(track);
    label.append(viewport);
    if (diamonds) {
      const value = document.createElement("span");
      value.className = "tile-diamonds";
      value.textContent = `· ${diamonds} 💎`;
      label.append(value);
    }
    const current = button.querySelector(".art");
    if (current) button.replaceChildren(current, label);
    else button.append(label);
    button.classList.remove("marquee");
    track.style.removeProperty("--marquee-duration");
  }

  function updateSponsorBadge(button, gift) {
    button.classList.toggle("illuminated", gift.lit === true);
    button.classList.toggle("pending", gift.lit !== true);
    let badge = button.querySelector(".tile-sponsor");
    if (!gift.lit) { badge?.remove(); return; }
    const sponsor = gift.illuminated_by;
    const nickname = String(sponsor?.nickname || "").trim();
    const avatarUrl = settings.show_participant_photo && /^https?:\/\//i.test(String(sponsor?.avatar || ""))
      ? String(sponsor.avatar) : "";
    const signature = `${nickname}\u0000${avatarUrl}`;
    if (badge?.dataset.signature === signature) return;
    if (!badge) {
      badge = document.createElement("span");
      badge.className = "tile-sponsor";
      button.append(badge);
    }
    badge.dataset.signature = signature;
    badge.title = nickname ? `Iluminado por ${nickname}` : "Presente iluminado";
    const avatar = document.createElement("span");
    avatar.className = "tile-sponsor-avatar";
    if (avatarUrl) {
      const image = new Image();
      image.alt = "";
      image.referrerPolicy = "no-referrer";
      image.src = avatarUrl;
      image.onerror = () => { avatar.replaceChildren(); avatar.textContent = Array.from(nickname)[0]?.toUpperCase() || "✦"; };
      avatar.append(image);
    } else avatar.textContent = nickname ? Array.from(nickname)[0]?.toUpperCase() : "✦";
    const label = document.createElement("span");
    label.className = "tile-sponsor-name";
    label.textContent = nickname || "Iluminado";
    badge.replaceChildren(avatar, label);
  }

  function syncGiftTicker(button) {
    const viewport = button.querySelector(".tile-name-viewport");
    const name = button.querySelector(".tile-name");
    const duplicate = button.querySelector(".tile-name-duplicate");
    const track = button.querySelector(".tile-name-track");
    if (!viewport || !name || !duplicate || !track) return;
    const overflows = name.textContent && name.scrollWidth > viewport.clientWidth + 1;
    button.classList.toggle("marquee", Boolean(overflows));
    duplicate.hidden = !overflows;
    if (overflows) {
      const seconds = Math.max(4, Math.min(10, Math.round(name.scrollWidth / 42)));
      track.style.setProperty("--marquee-duration", `${seconds}s`);
    } else track.style.removeProperty("--marquee-duration");
  }

  function setSettings(raw) {
    const previousMode = settings.display_mode;
    settings = { ...DEFAULT_SETTINGS, ...(raw && typeof raw === "object" ? raw : {}) };
    settings.display_mode = settings.display_mode === "compact" ? "compact" : "normal";
    applyVisualTheme(settings.visual_theme);
    settings.gifts_per_page = Math.max(1, Math.min(5, Number(settings.gifts_per_page) || 5));
    settings.rotation_seconds = Math.max(3, Math.min(30, Number(settings.rotation_seconds) || 6.5));
    settings.compact_rotation_seconds = Math.max(2, Math.min(30, Number(settings.compact_rotation_seconds) || 4));
    settings.compact_scale = Math.max(50, Math.min(100, Math.floor(Number(settings.compact_scale) || 85)));
    document.body.classList.toggle("mode-compact", settings.display_mode === "compact");
    document.body.style.setProperty("--compact-scale", String(settings.compact_scale / 100));
    if (previousMode !== settings.display_mode && activeEvent) {
      clearTimeout(activeTimer); activeTimer = 0; queue.unshift(activeEvent); activeEvent = null;
      $("#celebration").hidden = true;
    }
    if (!settings.enabled) $("#gallery").hidden = true;
    else { render(); if (previousMode !== settings.display_mode) playQueue(); }
  }

  function setState(raw) {
    const next = cleanState(raw);
    if (!next) return;
    const sameCycle = state && state.room_id === next.room_id && state.cycle_id === next.cycle_id;
    state = next;
    if (!sameCycle) {
      page = 0; queue = []; clearTimeout(activeTimer); activeTimer = 0; activeEvent = null;
      clearInterval(compactRotation); compactRotation = 0; compactRotationSignature = "";
      compactCurrentId = ""; compactPendingSignature = ""; compactLastIndex = 0; $("#celebration").hidden = true;
    }
    $("#gallery").hidden = !settings.enabled;
    render();
  }

  function artNode(gift, large = false) {
    const art = document.createElement("div");
    art.className = "art";
    art.dataset.giftId = gift.gift_id;
    const src = imageUrl(gift);
    if (src) {
      const image = new Image();
      image.alt = "";
      image.loading = "eager";
      image.src = src;
      image.onerror = () => { art.replaceChildren(); art.textContent = "✦"; art.classList.add("fallback"); };
      art.append(image);
    } else {
      art.textContent = "✦";
      art.classList.add("fallback");
    }
    if (large) art.classList.add("large");
    return art;
  }

  function render() {
    const box = $("#gallery");
    if (!settings.enabled) {
      box.hidden = true; clearInterval(rotation); rotation = 0; rotationSignature = "off";
      clearInterval(compactRotation); compactRotation = 0; compactRotationSignature = "off";
      return;
    }
    box.hidden = false;
    const gifts = state?.gifts || [];
    const pending = gifts.filter((gift) => !gift.lit);
    clearTimeout(completeHideTimer);
    if (settings.display_mode === "compact") {
      renderCompact(gifts, gifts.length);
      clearInterval(rotation); rotation = 0; rotationSignature = "compact";
      return;
    }
    $("#compactView").hidden = true;
    clearInterval(compactRotation); compactRotation = 0; compactRotationSignature = "";
    const total = gifts.length;
    const illuminated = gifts.filter((gift) => gift.lit).length;
    const count = Math.min(5, Math.max(1, Number(settings.gifts_per_page) || 5));
    const pages = Math.ceil(total / count);
    if (page >= pages) page = 0;
    $("#meter").hidden = !settings.show_meter;
    $("#score").textContent = `${illuminated} / ${total}`;
    $("#fill").setAttribute("stroke-dasharray", `${total ? (100 * illuminated / total) : 0} 100`);
    const geekFill = $("#geekProgressFill");
    if (geekFill) geekFill.style.width = `${total ? (100 * illuminated / total) : 0}%`;
    $("#left").textContent = pending.length
      ? (pending.length === 1 ? "Falta 1 presente para iluminar" : `Faltam ${pending.length} presentes para iluminar`)
      : (total ? "Galeria completa! Todos os presentes foram iluminados!" : "Aguardando a galeria oficial do TikTok");
    clearTimeout(completeHideTimer);
    if (settings.hide_after_complete && total > 0 && pending.length === 0) {
      completeHideTimer = setTimeout(() => {
        if (state?.remaining === 0 && !queue.length && !activeTimer) box.hidden = true;
      }, Math.max(2100, settings.finale_seconds * 1000 + 250));
    }

    const row = $("#giftRow");
    const visible = gifts.slice(page * count, page * count + count);
    const valid = new Set(visible.map((gift) => gift.gift_id));
    for (const [giftId, node] of pageGifts) {
      if (!valid.has(giftId)) { node.remove(); pageGifts.delete(giftId); }
    }
    for (const gift of visible) {
      let button = pageGifts.get(gift.gift_id);
      if (!button) {
        button = document.createElement("button");
        button.type = "button";
        button.className = "tile";
        button.disabled = liveMode;
        button.dataset.giftId = gift.gift_id;
        pageGifts.set(gift.gift_id, button);
      }
      const giftName = displayGiftName(gift);
      button.title = gift.lit && gift.illuminated_by?.nickname
        ? `Iluminado por ${gift.illuminated_by.nickname}` : giftName;
      const currentArt = button.querySelector(".art");
      if (!currentArt || currentArt.dataset.src !== imageUrl(gift)) {
        const art = artNode(gift);
        art.dataset.src = imageUrl(gift);
        button.replaceChildren(art);
      }
      updateGiftLabel(button, gift, giftName);
      updateSponsorBadge(button, gift);
      button.onclick = () => demoIlluminate(gift.gift_id);
      row.append(button);
      syncGiftTicker(button);
    }
    if (!total) row.replaceChildren();

    const dots = $("#dots");
    dots.replaceChildren();
    if (pages > 6) dots.textContent = `${page + 1} / ${pages}`;
    else for (let index = 0; index < pages; index++) {
      const dot = document.createElement("i");
      if (index === page) dot.className = "on";
      dots.append(dot);
    }
    syncRotation(pages);
  }

  function compactSelectGift(gifts) {
    if (!gifts.length) { compactCurrentId = ""; return null; }
    const signature = gifts.map((gift) => gift.gift_id).join("|");
    const currentIndex = gifts.findIndex((gift) => gift.gift_id === compactCurrentId);
    if (currentIndex < 0) {
      compactCurrentId = gifts[(compactPendingSignature ? compactLastIndex : 0) % gifts.length].gift_id;
    }
    compactPendingSignature = signature;
    compactLastIndex = gifts.findIndex((gift) => gift.gift_id === compactCurrentId);
    return gifts[compactLastIndex] || gifts[0];
  }

  function renderCompact(gifts, total) {
    const view = $("#compactView");
    const complete = total > 0 && gifts.every((item) => item.lit);
    const waiting = total === 0;
    const event = activeEvent;
    const gift = event
      ? (state?.gifts || []).find((item) => item.gift_id === String(event.gift_id)) || { gift_id: event.gift_id, name: event.gift_name, image: "" }
      : compactSelectGift(gifts);
    const title = $("#compactName");
    const caption = $("#compactCaption");
    const art = $("#compactGift");
    const signature = `${gift?.gift_id || "done"}:${event ? `event-${compactEventSequence}` : "idle"}:${complete}:${waiting}`;
    if (art.dataset.signature !== signature) {
      art.dataset.signature = signature;
      art.replaceChildren();
      if (gift) art.append(artNode(gift, true));
      else art.textContent = complete ? "✦" : "";
      art.classList.remove("compact-enter");
      void art.offsetWidth;
      art.classList.add("compact-enter");
    }
    view.classList.toggle("compact-celebrating", Boolean(event));
    view.classList.toggle("compact-illuminated", gift?.lit === true);
    view.classList.toggle("compact-pending", Boolean(gift) && gift.lit !== true);
    if (event) {
      title.textContent = String(event.nickname || "Participante");
      title.title = title.textContent;
      caption.textContent = event.completed ? "Completou!" : "Iluminou!";
      view.classList.toggle("compact-final", event.completed === true);
    } else {
      title.textContent = gift ? (settings.show_names ? displayGiftName(gift) : "") : complete ? "✦" : "GALERIA";
      title.title = gift ? displayGiftName(gift) : "";
      caption.textContent = gift?.lit
        ? (gift.illuminated_by?.nickname ? `Iluminado por ${gift.illuminated_by.nickname}` : "Presente iluminado")
        : waiting ? "Aguardando a galeria" : settings.compact_show_remaining
          ? (state?.remaining === 1 ? "Falta 1" : `Faltam ${state?.remaining ?? total}`) : "";
      view.classList.toggle("compact-final", complete);
    }
    $("#compactProgress").hidden = !settings.compact_show_progress;
    $("#compactProgressFill").style.width = `${total ? (100 * gifts.filter((item) => item.lit).length / total) : 0}%`;
    view.hidden = false;
    if (settings.hide_after_complete && complete && !event && !queue.length && !activeTimer) {
      clearTimeout(completeHideTimer);
      completeHideTimer = setTimeout(() => { if (state?.remaining === 0 && !queue.length && !activeTimer) $("#gallery").hidden = true; }, Math.max(2100, settings.finale_seconds * 1000 + 250));
    }
    syncCompactRotation(gifts);
  }

  function syncCompactRotation(gifts) {
    const signature = gifts.length > 1 && !activeTimer && !activeEvent
      ? `${settings.compact_rotation_seconds}:${gifts.map((gift) => gift.gift_id).join("|")}` : "off";
    if (signature === compactRotationSignature) return;
    clearInterval(compactRotation); compactRotation = 0; compactRotationSignature = signature;
    if (gifts.length > 1 && !activeTimer && !activeEvent) compactRotation = setInterval(nextCompactGift, settings.compact_rotation_seconds * 1000);
  }

  function nextCompactGift() {
    const gifts = state?.gifts || [];
    if (settings.display_mode !== "compact" || activeTimer || gifts.length < 2) return;
    const index = gifts.findIndex((gift) => gift.gift_id === compactCurrentId);
    compactLastIndex = (index + 1 + gifts.length) % gifts.length;
    compactCurrentId = gifts[compactLastIndex].gift_id;
    render();
  }

  function syncRotation(pages) {
    const signature = pages > 1 ? `${pages}:${settings.rotation_seconds}` : "off";
    if (signature === rotationSignature) return;
    clearInterval(rotation);
    rotation = 0;
    rotationSignature = signature;
    if (pages > 1) rotation = setInterval(nextPage, settings.rotation_seconds * 1000);
  }

  function nextPage() {
    const gifts = state?.gifts || [];
    const pages = Math.ceil(gifts.length / Math.max(1, Number(settings.gifts_per_page) || 5));
    if (pages > 1) { page = (page + 1) % pages; render(); }
  }

  function celebration(event) {
    if (!settings.celebration_enabled && !event.completed) return;
    queue.push(event);
    playQueue();
  }

  function playQueue() {
    if (settings.display_mode === "compact") { playCompactQueue(); return; }
    const box = $("#celebration");
    if (activeTimer || !queue.length) return;
    const event = queue.shift();
    activeEvent = event;
    const final = event.completed === true && settings.finale_enabled;
    const name = event.nickname || "Participante";
    const info = document.createElement("div");
    const photo = document.createElement("em");
    if (settings.show_participant_photo && /^https?:\/\//i.test(event.avatar || "")) {
      const image = new Image(); image.alt = ""; image.referrerPolicy = "no-referrer"; image.src = event.avatar;
      image.onerror = () => { photo.replaceChildren(); photo.textContent = Array.from(name)[0]?.toUpperCase() || "✦"; };
      photo.append(image);
    } else photo.textContent = Array.from(name)[0]?.toUpperCase() || "✦";
    info.append(Object.assign(document.createElement("strong"), { textContent: name }));
    info.append(Object.assign(document.createElement("small"), { textContent: final ? "iluminou o último presente!" : `iluminou ${displayGiftName({ name: event.gift_name || "um presente" })}` }));
    const gift = (state?.gifts || []).find((item) => item.gift_id === String(event.gift_id));
    const visual = artNode(gift || { gift_id: event.gift_id, name: event.gift_name, image: "" }, true);
    box.className = final ? "final" : "";
    box.replaceChildren(photo, info, visual);
    if (settings.particles_enabled) {
      for (let index = 0; index < (final ? 36 : 12); index++) {
        const spark = document.createElement("i"); spark.className = "spark";
        spark.style.setProperty("--r", `${index * 137.5}deg`);
        spark.style.animationDelay = `${(index % 9) * 0.11}s`;
        box.append(spark);
      }
    }
    box.hidden = false;
    activeTimer = setTimeout(() => {
      box.hidden = true; activeTimer = 0; activeEvent = null;
      if (!queue.length && settings.hide_after_complete && state?.remaining === 0) $("#gallery").hidden = true;
      playQueue();
    }, final ? settings.finale_seconds * 1000 : settings.celebration_seconds * 1000);
  }

  function playCompactQueue() {
    if (activeTimer || !queue.length) return;
    const event = queue.shift();
    activeEvent = event;
    compactEventSequence += 1;
    clearInterval(compactRotation); compactRotation = 0; compactRotationSignature = "off";
    render();
    const final = event.completed === true && settings.finale_enabled;
    if (settings.particles_enabled) {
      const art = $("#compactGift");
      for (let index = 0; index < (final ? 22 : 10); index++) {
        const spark = document.createElement("i"); spark.className = "compact-spark";
        spark.style.setProperty("--spark-angle", `${index * 137.5}deg`);
        spark.style.animationDelay = `${(index % 7) * 0.08}s`;
        art.append(spark);
      }
    }
    activeTimer = setTimeout(() => {
      activeTimer = 0; activeEvent = null;
      if (settings.hide_after_complete && state?.remaining === 0 && !queue.length) $("#gallery").hidden = true;
      render(); playQueue();
    }, final ? settings.finale_seconds * 1000 : settings.celebration_seconds * 1000);
  }

  function demoIlluminate(giftId) {
    if (!demoMode || !state) return;
    const gift = state.gifts.find((item) => item.gift_id === String(giftId) && !item.lit);
    if (!gift) return;
    gift.lit = true;
    const names = ["Ana Clara", "Bruno", "Mariana", "Pedro Henrique"];
    const nickname = names[demoPerson++ % names.length];
    gift.illuminated_by = { nickname, avatar: "" };
    const event = { gift_id: gift.gift_id, gift_name: gift.name, nickname, completed: state.gifts.every((item) => item.lit) };
    state = cleanState(state);
    render(); celebration(event);
  }

  async function loadCatalog() {
    try {
      const response = await fetch("/api/gifts", { cache: "no-store" });
      const data = await response.json();
      if (data.success && Array.isArray(data.gifts)) {
        giftMap = Object.fromEntries(data.gifts.map((gift) => [String(gift.id), gift.icon_local || ""]));
        if (demoMode && !state && data.gifts.length) {
          const gifts = data.gifts.slice(0, 20).map((gift, index) => ({
            gift_id: String(gift.id), name: gift.name_pt || gift.name || "Presente",
            image: gift.icon_local || "", diamonds: Number(gift.diamond_count) || 0,
            lit: index < Math.min(5, data.gifts.length),
            illuminated_by: index < Math.min(5, data.gifts.length)
              ? { nickname: ["Ana Clara", "Bruno", "Mariana", "Pedro Henrique", "Camila"][index], avatar: "" } : null,
          }));
          setState({ room_id: "preview", cycle_id: "preview", gifts });
        } else render();
      }
    } catch { /* A imagem local do presente pode chegar no snapshot sem mapa auxiliar. */ }
  }

  async function loadSnapshot() {
    try {
      const response = await fetch(`/api/public-overlays/gift-gallery/snapshot?key=${encodeURIComponent(key)}`, { cache: "no-store" });
      const data = await response.json();
      if (!response.ok || !data.success) return;
      setSettings(data.settings);
      setState(data.state);
    } catch { /* Preserve the last valid state while the socket reconnects. */ }
  }

  function connect() {
    if (!key) return;
    clearTimeout(reconnectTimer);
    const scheme = location.protocol === "https:" ? "wss:" : "ws:";
    socket = new WebSocket(`${scheme}//${location.host}/overlay-browser?overlay=gift-gallery&key=${encodeURIComponent(key)}`);
    socket.addEventListener("open", () => { reconnectDelay = 1000; loadSnapshot(); });
    socket.addEventListener("message", (event) => {
      let data; try { data = JSON.parse(event.data); } catch { return; }
      if (data.type === "gift_gallery_state") setState(data.state);
      else if (data.type === "gift_gallery_illuminated") celebration(data);
      else if (data.type === "gift_gallery_settings") setSettings(data.settings);
    });
    socket.addEventListener("close", () => {
      reconnectTimer = setTimeout(connect, reconnectDelay);
      reconnectDelay = Math.min(30000, reconnectDelay * 2);
    });
    socket.addEventListener("error", () => socket?.close());
  }

  for (let index = 0; index < 90; index++) {
    const star = document.createElement("i");
    star.style.left = `${Math.random() * 100}%`; star.style.top = `${Math.random() * 100}%`;
    star.style.animationDelay = `${-Math.random() * 5}s`; $("#stars").append(star);
  }
  window.TikPlayGiftGallery = { setState, setSettings };
  window.addEventListener("message", (event) => {
    if (event.origin !== location.origin || !demoMode) return;
    if (event.data?.type === "gift_gallery_demo_config") { setSettings(event.data.settings); return; }
    if (event.data?.type !== "gift_gallery_demo") return;
    if (event.data.action === "complete") {
      (state?.gifts || []).filter((gift) => !gift.lit).forEach((gift) => demoIlluminate(gift.gift_id));
    } else demoIlluminate((state?.gifts || []).find((gift) => !gift.lit)?.gift_id);
  });

  if (demoMode && (params.get("display_mode") === "compact" || params.has("visual_theme"))) {
    const theme = params.get("visual_theme");
    setSettings({ ...settings, display_mode: params.get("display_mode") === "compact" ? "compact" : settings.display_mode,
      visual_theme: ["orbita", "geek_hud", "geek_arcade"].includes(theme) ? theme : settings.visual_theme });
  }
  if (demoMode) loadCatalog();
  else if (liveMode) { loadSnapshot(); connect(); }
})();
