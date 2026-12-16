"use strict";

(() => {
  const params = new URLSearchParams(location.search);
  const publicKey = params.get("key") || "";
  const demo = params.get("demo") === "1";
  const preview = params.get("preview") === "1";
  const stage = document.getElementById("stage");
  if (preview) stage.classList.add("is-preview");
  const rank = document.getElementById("rank");
  const canvas = document.getElementById("snow");
  const ctx = canvas.getContext("2d", { alpha: true });
  const WINDOW_MS = 5000;
  const MAX_PARTICLES = 120;
  const users = new Map();
  const recentLikes = [];
  const seenEventIds = new Set();
  const seenEventOrder = [];
  const particles = [];
  let settings = { enabled: true, snow_enabled: true, count: 4, size: 1, x: 4, y: 12, opacity: 1, snow_intensity: 72, gold_threshold: 1000, inactivity_seconds: 5 };
  let width = 0;
  let height = 0;
  let pixelRatio = 1;
  let goldMix = 0;
  let lastActivityAt = 0;
  let lastFrame = performance.now();
  let socket;
  let reconnectTimer;
  let demoTimer;
  let closing = false;

  function safeAvatar(value) {
    try {
      const url = new URL(String(value || ""), location.origin);
      return ["https:", "http:"].includes(url.protocol) ? url.href : "";
    } catch { return ""; }
  }

  function currentUser(item) {
    const id = String(item.user_id || "").trim();
    const user = String(item.user || item.username || "").trim();
    const key = id || user;
    if (!key) return null;
    let entry = users.get(key);
    if (!entry && id) {
      for (const [oldKey, old] of users) {
        if (!old.user_id && old.user === user) { users.delete(oldKey); entry = old; break; }
      }
    }
    if (!entry) entry = { key, user_id: id, user, nickname: "Visitante", avatar: "", likes: 0, last: 0, element: null, avatarNode: null, nameNode: null, totalNode: null };
    entry.key = key;
    if (id) entry.user_id = id;
    if (user) entry.user = user;
    const nickname = String(item.nickname || item.user || item.username || "").trim();
    if (nickname) entry.nickname = nickname;
    if (item.avatar) entry.avatar = String(item.avatar);
    users.set(key, entry);
    return entry;
  }

  function makeEntry(user) {
    const row = document.createElement("div");
    row.className = "entry";
    row.dataset.key = user.key;
    const initial = document.createElement("span");
    initial.className = "initial";
    const name = document.createElement("span");
    name.className = "name";
    const likes = document.createElement("span");
    likes.className = "likes";
    const heart = document.createElement("span");
    heart.className = "heart";
    heart.setAttribute("aria-hidden", "true");
    heart.textContent = "♥";
    const total = document.createElement("span");
    total.className = "total";
    likes.append(heart, total);
    row.append(initial, name, likes);
    user.element = row;
    user.avatarNode = initial;
    user.nameNode = name;
    user.totalNode = total;
    user.lastRenderedLikes = null;
    return row;
  }

  function updateAvatar(user) {
    const label = Array.from(user.nickname || user.user || "?")[0]?.toLocaleUpperCase("pt-BR") || "?";
    const url = safeAvatar(user.avatar);
    const current = user.avatarNode;
    if (current instanceof HTMLImageElement && current.dataset.src === url) return;
    if (!url) {
      const initial = document.createElement("span");
      initial.className = "initial";
      initial.textContent = label;
      current.replaceWith(initial);
      user.avatarNode = initial;
      return;
    }
    const image = new Image();
    image.className = "avatar";
    image.alt = "";
    image.referrerPolicy = "no-referrer";
    image.dataset.src = url;
    image.onerror = () => {
      if (image.isConnected) {
        const initial = document.createElement("span");
        initial.className = "initial";
        initial.textContent = label;
        image.replaceWith(initial);
        user.avatarNode = initial;
      }
    };
    image.src = url;
    current.replaceWith(image);
    user.avatarNode = image;
  }

  function renderRanking() {
    if (!settings.enabled) { rank.hidden = true; return; }
    rank.hidden = false;
    const sorted = [...users.values()].sort((a, b) => b.likes - a.likes || b.last - a.last).slice(0, settings.count);
    const visible = new Set(sorted.map(user => user.key));
    for (const row of [...rank.children]) if (!visible.has(row.dataset.key)) row.remove();
    const now = performance.now();
    sorted.forEach((user, index) => {
      if (!user.element || !user.element.isConnected) rank.append(makeEntry(user));
      const row = user.element;
      const name = user.nickname || user.user || "Visitante";
      user.nameNode.textContent = name;
      user.nameNode.title = name;
      updateAvatar(user);
      if (user.lastRenderedLikes !== user.likes) {
        user.totalNode.textContent = Math.max(0, user.likes).toLocaleString("pt-BR");
        if (user.lastRenderedLikes !== null && user.likesBumpedAt > 0) {
          user.totalNode.classList.remove("bump");
          void user.totalNode.offsetWidth;
          user.totalNode.classList.add("bump");
        }
        user.lastRenderedLikes = user.likes;
      }
      const active = now - user.last < settings.inactivity_seconds * 1000;
      row.classList.toggle("active", active);
      if (rank.children[index] !== row) rank.insertBefore(row, rank.children[index] || null);
    });
  }

  function applyRanking(list, markSnowActivity = false) {
    if (!Array.isArray(list)) return;
    // O servidor envia o ranking global autoritativo (até 10). Remover chaves
    // ausentes reconcilia resets durante reconexão sem recriar os nós mantidos.
    const incoming = new Set(list.map(item => {
      const id = String(item?.user_id || "").trim();
      return id || String(item?.user || item?.username || "").trim();
    }).filter(Boolean));
    for (const [key, user] of users) {
      if (incoming.has(key)) continue;
      user.element?.remove();
      users.delete(key);
    }
    const activityNow = markSnowActivity ? performance.now() : 0;
    for (const item of list) {
      const user = currentUser(item || {});
      if (!user) continue;
      const next = Math.max(0, Math.floor(Number(item.likes) || 0));
      if (next > user.likes) {
        user.likesBumpedAt = activityNow || performance.now();
        if (markSnowActivity) {
          // O ranking é autoritativo. Se o pacote de atividade não chegar,
          // qualquer aumento individual ainda mantém a neve ativa.
          user.last = activityNow;
          lastActivityAt = activityNow;
        }
      }
      user.likes = next;
    }
    renderRanking();
  }

  function applySettings(next = {}) {
    settings = {
      enabled: next.enabled !== false,
      snow_enabled: next.snow_enabled !== false,
      count: Math.max(1, Math.min(10, Math.round(Number(next.count) || 4))),
      size: Math.max(.6, Math.min(1.8, Number(next.size) || 1)),
      x: Math.max(0, Math.min(100, Number(next.x) || 0)),
      y: Math.max(0, Math.min(100, Number(next.y) || 0)),
      opacity: Math.max(.2, Math.min(1, Number(next.opacity) || 1)),
      snow_intensity: Math.max(0, Math.min(MAX_PARTICLES, Math.round(Number(next.snow_intensity) || 0))),
      gold_threshold: Math.max(1, Math.round(Number(next.gold_threshold) || 1000)),
      inactivity_seconds: Math.max(1, Math.min(30, Number(next.inactivity_seconds) || 5)),
    };
    rank.style.setProperty("--rank-x", `${settings.x}%`);
    rank.style.setProperty("--rank-y", `${settings.y}%`);
    rank.style.setProperty("--rank-size", settings.size);
    rank.style.setProperty("--rank-preview-scale", preview ? 1.75 : 1);
    rank.style.setProperty("--rank-opacity", settings.opacity);
    rank.hidden = !settings.enabled;
    renderRanking();
  }

  function seedRecentBuckets(buckets) {
    if (!Array.isArray(buckets)) return;
    const now = performance.now();
    buckets.slice(0, 20).forEach((count, index) => {
      const amount = Math.max(0, Math.floor(Number(count) || 0));
      if (amount) {
        const age = 4875 - index * 250;
        recentLikes.push({ t: now - age, n: amount });
        lastActivityAt = Math.max(lastActivityAt, now - age);
      }
    });
  }

  function onActivity(item = {}) {
    const eventId = String(item.event_id || "");
    if (eventId && seenEventIds.has(eventId)) return;
    const count = Math.max(0, Math.floor(Number(item.like_count ?? item.count) || 0));
    if (!count) return;
    if (eventId) {
      seenEventIds.add(eventId);
      seenEventOrder.push(eventId);
      while (seenEventOrder.length > 3000) seenEventIds.delete(seenEventOrder.shift());
    }
    const user = currentUser(item);
    const now = performance.now();
    recentLikes.push({ t: now, n: count });
    lastActivityAt = now;
    if (user) user.last = now;
    renderRanking();
  }

  function resize() {
    const rect = stage.getBoundingClientRect();
    const oldWidth = width;
    const oldHeight = height;
    width = rect.width;
    height = rect.height;
    if (oldWidth && oldHeight) for (const particle of particles) { particle.x *= width / oldWidth; particle.y *= height / oldHeight; }
    pixelRatio = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(width * pixelRatio);
    canvas.height = Math.round(height * pixelRatio);
    ctx.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
  }

  function newFlake() {
    // Raios definidos na largura-base 1080 para que os flocos permaneçam
    // legíveis em fontes verticais 1080x1920 e em resoluções proporcionais.
    return { x: Math.random() * width, y: Math.random() * height * .85, radius: 3 + Math.random() * 3.4, speed: 42 + Math.random() * 58, phase: Math.random() * Math.PI * 2, alpha: 0, maxAlpha: .62 + Math.random() * .25, gold: Math.random() };
  }

  function frame(now) {
    const dt = Math.min(.05, (now - lastFrame) / 1000);
    lastFrame = now;
    while (recentLikes.length && now - recentLikes[0].t > WINDOW_MS) recentLikes.shift();
    const recentTotal = recentLikes.reduce((sum, event) => sum + event.n, 0);
    const active = lastActivityAt > 0 && now - lastActivityAt <= settings.inactivity_seconds * 1000;
    const mixedThreshold = settings.gold_threshold / 2;
    const goldTarget = recentTotal >= settings.gold_threshold ? 1 : recentTotal >= mixedThreshold ? .48 : 0;
    goldMix += (goldTarget - goldMix) * Math.min(1, dt * 1.3);
    const limit = settings.snow_enabled && active ? settings.snow_intensity : 0;
    if (active && particles.length < limit && particles.length < MAX_PARTICLES) {
      for (let index = 0; index < Math.min(2, limit - particles.length, MAX_PARTICLES - particles.length); index++) particles.push(newFlake());
    }
    ctx.clearRect(0, 0, width, height);
    const scale = width / 1080;
    for (let index = particles.length - 1; index >= 0; index--) {
      const flake = particles[index];
      flake.y += flake.speed * scale * dt;
      flake.x += Math.sin(flake.phase + now / 1900) * 14 * scale * dt;
      const keep = index < limit;
      flake.alpha = keep ? Math.min(flake.maxAlpha, flake.alpha + dt * .55) : Math.max(0, flake.alpha - dt * .24);
      if (flake.y > height + 12 || (!keep && flake.alpha <= 0)) { particles.splice(index, 1); continue; }
      if (flake.x < -8) flake.x = width + 8;
      if (flake.x > width + 8) flake.x = -8;
      ctx.globalAlpha = flake.alpha;
      ctx.fillStyle = flake.gold < goldMix ? "#ffda85" : "#ffffff";
      ctx.beginPath();
      ctx.arc(flake.x, flake.y, flake.radius * scale, 0, Math.PI * 2);
      ctx.fill();
      if (flake.radius > 2.45) {
        const radius = flake.radius * scale;
        ctx.strokeStyle = ctx.fillStyle;
        ctx.lineWidth = .9 * scale;
        ctx.beginPath();
        ctx.moveTo(flake.x - radius, flake.y); ctx.lineTo(flake.x + radius, flake.y);
        ctx.moveTo(flake.x, flake.y - radius); ctx.lineTo(flake.x, flake.y + radius);
        ctx.stroke();
      }
    }
    ctx.globalAlpha = 1;
    renderRanking();
    requestAnimationFrame(frame);
  }

  async function loadSnapshot() {
    try {
      const response = await fetch(`/api/public-overlays/likes-christmas/snapshot?key=${encodeURIComponent(publicKey)}`, { cache: "no-store" });
      if (!response.ok) return;
      const data = await response.json();
      if (!data.success) return;
      if (Array.isArray(data.recent_like_buckets)) { recentLikes.length = 0; seedRecentBuckets(data.recent_like_buckets); }
      applySettings(data.settings || {});
      applyRanking(data.ranking || []);
    } catch { /* mantém a última imagem válida durante reconexões */ }
  }

  function connect() {
    if (closing || !publicKey) return;
    const protocol = location.protocol === "https:" ? "wss" : "ws";
    socket = new WebSocket(`${protocol}://${location.host}/overlay-browser?overlay=likes-christmas&key=${encodeURIComponent(publicKey)}`);
    socket.onopen = loadSnapshot;
    socket.onmessage = event => {
      try {
        const message = JSON.parse(event.data);
        if (message.type === "likes_ranking") applyRanking(message.ranking || [], true);
        else if (message.type === "likes_christmas_activity") onActivity(message.activity || {});
        else if (message.type === "likes_christmas_settings") applySettings(message.settings || {});
      } catch { /* ignora mensagens fora do contrato da sobreposição */ }
    };
    socket.onclose = event => {
      if (closing || event.code === 1008) return;
      reconnectTimer = setTimeout(connect, 2500);
    };
  }

  window.addEventListener("message", event => {
    if (event.origin !== location.origin || event.data?.type !== "likes-christmas-preview-config") return;
    applySettings(event.data.settings || {});
  });
  window.addEventListener("pagehide", () => {
    closing = true;
    clearTimeout(reconnectTimer);
    clearInterval(demoTimer);
    socket?.close();
  }, { once: true });

  new ResizeObserver(resize).observe(stage);
  resize();
  applySettings(settings);
  requestAnimationFrame(frame);
  if (demo) {
    applyRanking([
      { user_id: "demo-ana", user: "ana", nickname: "Ana", likes: 12450 },
      { user_id: "demo-bruno", user: "bruno", nickname: "Bruno", likes: 8950 },
      { user_id: "demo-carla", user: "carla", nickname: "Carla", likes: 4600 },
      { user_id: "demo-rafael", user: "rafael", nickname: "Rafael", likes: 2300 },
    ]);
    let index = 0;
    demoTimer = setInterval(() => {
      const samples = [...users.values()];
      if (!samples.length) return;
      const user = samples[index++ % samples.length];
      onActivity({ user_id: user.user_id, user: user.user, nickname: user.nickname, avatar: user.avatar, like_count: 30 + Math.round(Math.random() * 180) });
      user.likes += 30 + Math.round(Math.random() * 180);
      renderRanking();
    }, 700);
  } else connect();
})();
