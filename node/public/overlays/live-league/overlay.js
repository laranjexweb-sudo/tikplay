"use strict";

(() => {
  const root = document.querySelector("[data-live-league]");
  const layoutRoot = document.querySelector("[data-live-league-layout]");
  if (!root || !layoutRoot) return;

  const LEAGUES = new Set(["A1", "A2", "A3", "B1", "B2", "B3", "B4", "B5",
    "A4", "A5", "S", "C1", "C2", "C3", "C4", "C5", "D1", "D2", "D3", "D4", "D5"]);
  const COLORS = {
    A: ["#f6c36d", "#ffe8ac", "#995a24"],
    S: ["#d5a6ff", "#f0dcff", "#693f98"],
    B: ["#8ebcff", "#d7ebff", "#375f98"],
    C: ["#efa77d", "#ffe1cc", "#984f2c"],
    D: ["#c59a9e", "#f3d9db", "#794e58"],
  };
  const query = new URLSearchParams(location.search);
  const demo = query.get("demo") === "1";
  const preview = query.get("preview") === "1";
  const key = query.get("key") || "";
  let settingsRevision = -1;
  let socket;
  let currentLiveState = null;

  const pieces = () => '<span class="tp-live-league__pieces" data-pieces aria-label="Fragmentos ou estrelas da Liga LIVE"><i class="tp-live-league__piece"></i><i class="tp-live-league__piece"></i><i class="tp-live-league__piece"></i></span>';
  const badge = () => '<svg class="tp-live-league__badge" viewBox="0 0 40 40" aria-label="Divisão da Liga LIVE"><path d="M10 4H30L39 15Q40 17 37 20L22 37Q20 39 18 37L3 20Q0 17 1 15Z" fill="var(--tp-live-league-dark)" stroke="var(--tp-live-league-light)" stroke-width="1.2" stroke-linejoin="round"/><path d="M11 7H29L36 16 20 34 4 16Z" fill="var(--tp-live-league-accent)" stroke="var(--tp-live-league-dark)" stroke-width=".8"/><path d="M11 7H29L32 11H8Z" fill="var(--tp-live-league-light)" opacity=".8"/><path d="M4 16H36L20 34Z" fill="var(--tp-live-league-dark)" opacity=".25"/><text class="tp-live-league__tier" x="20" y="21" text-anchor="middle" font-size="13" fill="var(--tp-live-league-dark)" stroke="var(--tp-live-league-light)" stroke-width=".55" paint-order="stroke"></text></svg>';
  const rail = () => '<div class="tp-live-league__rail" data-rail aria-label="Progresso"><div class="tp-live-league__meter" data-meter></div></div>';

  const templates = {
    A: () => `${badge()}<div class="tp-live-league__data"><div class="tp-live-league__line">${pieces()}<span class="tp-live-league__state" data-state></span></div>${rail()}<span class="tp-live-league__remain" data-remain></span><span class="tp-live-league__detail" data-live-detail></span></div>`,
    B: () => `<div class="tp-live-league__ribbon">${badge()}<div class="tp-live-league__ribbon-info">${pieces()}<span class="tp-live-league__state" data-state></span></div></div>${rail()}<span class="tp-live-league__remain" data-remain></span><span class="tp-live-league__detail" data-live-detail></span>`,
    C: () => `<div class="tp-live-league__line">${badge()}<div class="tp-live-league__stack">${pieces()}<span class="tp-live-league__remain" data-remain></span></div><span class="tp-live-league__state" data-state></span></div>${rail()}<span class="tp-live-league__detail" data-live-detail></span>`,
  };

  function safeInt(value, min, max, fallback) {
    const n = Number(value);
    return Number.isFinite(n) ? Math.max(min, Math.min(max, Math.floor(n))) : fallback;
  }

  function normalize(raw, liveState = null) {
    if (!raw || typeof raw !== "object") return null;
    const autoLeague = liveState?.source === "tiktoklive" && LEAGUES.has(String(liveState.league || "").toUpperCase());
    const league = String((autoLeague && liveState.league) || raw.league || "").toUpperCase();
    const maintenance = raw.maintenance_threshold == null ? null : safeInt(raw.maintenance_threshold, 0, 2_000_000_000, null);
    const fragment = raw.fragment_threshold == null ? null : safeInt(raw.fragment_threshold, 1, 2_000_000_000, null);
    const hasManualGoals = raw.configured === true && maintenance !== null && fragment !== null && fragment > maintenance;
    if ((!hasManualGoals && !autoLeague) || !LEAGUES.has(league)) return null;
    const liveStars = liveState?.star_count == null ? null : safeInt(liveState.star_count, 0, 3, null);
    return {
      league,
      fragments: liveStars === null ? safeInt(raw.fragments, 0, 3, 0) : liveStars,
      diamonds: safeInt(raw.diamonds, 0, 2_000_000_000, 0),
      maintenance_threshold: maintenance,
      fragment_threshold: fragment,
      has_manual_goals: hasManualGoals,
      live_state: autoLeague ? liveState : null,
      style: ["A", "B", "C"].includes(String(raw.style || "").toUpperCase()) ? String(raw.style).toUpperCase() : "A",
      accent_color: /^#[0-9a-f]{6}$/i.test(String(raw.accent_color || "")) ? String(raw.accent_color).toLowerCase() : "",
      scale: safeInt(raw.scale, 50, 200, 100),
      x: safeInt(raw.x, 0, 100, 50),
      y: safeInt(raw.y, 0, 100, 16),
      opacity: safeInt(raw.opacity, 20, 100, 100),
      show_bar: raw.show_bar !== false,
      show_goal: raw.show_goal !== false,
      updated_at: safeInt(raw.updated_at, 0, Number.MAX_SAFE_INTEGER, 0),
    };
  }

  function render(raw, liveState = currentLiveState, force = false) {
    const next = normalize(raw, liveState);
    if (!next) {
      root.hidden = true;
      layoutRoot.replaceChildren();
      return;
    }
    if (!force && next.updated_at && next.updated_at < settingsRevision) return;
    settingsRevision = Math.max(settingsRevision, next.updated_at || 0);
    const palette = [...(COLORS[next.league[0]] || COLORS.A)];
    if (next.accent_color) palette[0] = next.accent_color;
    root.style.setProperty("--tp-live-league-accent", palette[0]);
    root.style.setProperty("--tp-live-league-light", palette[1]);
    root.style.setProperty("--tp-live-league-dark", palette[2]);
    root.style.setProperty("--tp-live-league-x", `${next.x}%`);
    root.style.setProperty("--tp-live-league-y", `${next.y}%`);
    root.style.setProperty("--tp-live-league-scale", String(next.scale / 100));
    root.style.setProperty("--tp-live-league-opacity", String(next.opacity / 100));

    const priorStyle = layoutRoot.dataset.style;
    if (priorStyle !== next.style || !layoutRoot.firstElementChild) {
      layoutRoot.dataset.style = next.style;
      layoutRoot.innerHTML = templates[next.style]();
    }
    const tier = layoutRoot.querySelector(".tp-live-league__tier");
    if (tier && tier.textContent !== next.league) tier.textContent = next.league;
    const dots = layoutRoot.querySelectorAll("[data-pieces] .tp-live-league__piece");
    dots.forEach((dot, index) => dot.classList.toggle("is-on", index < next.fragments));
    const state = next.has_manual_goals
      ? (next.diamonds < next.maintenance_threshold ? "Em risco"
        : next.diamonds < next.fragment_threshold ? "Manutenção" : "Meta atingida")
      : (next.live_state?.own_rank ? `Posição #${next.live_state.own_rank}` : "Liga ativa");
    layoutRoot.querySelectorAll("[data-state]").forEach(node => { node.textContent = state; });
    let remain = "";
    if (next.has_manual_goals && next.diamonds < next.maintenance_threshold) {
      remain = `💎 ${(next.maintenance_threshold - next.diamonds).toLocaleString("pt-BR")} até manutenção`;
    } else if (next.has_manual_goals && next.diamonds < next.fragment_threshold) {
      remain = `💎 ${(next.fragment_threshold - next.diamonds).toLocaleString("pt-BR")} até +1 fragmento`;
    } else if (next.has_manual_goals) {
      remain = "Meta atingida";
    }
    const score = next.live_state?.current_score;
    const rank = next.live_state?.own_rank;
    const liveDetail = [score == null ? "" : `Pontuação TikTok ${Number(score).toLocaleString("pt-BR")}`,
      rank ? `posição #${rank}` : ""].filter(Boolean).join(" · ");
    layoutRoot.querySelectorAll("[data-live-detail]").forEach(node => { node.textContent = liveDetail; });
    layoutRoot.querySelectorAll("[data-remain]").forEach(node => { node.textContent = next.show_goal ? remain : ""; });
    const progress = next.has_manual_goals
      ? Math.max(0, Math.min(100, next.diamonds / next.fragment_threshold * 100)) : 0;
    layoutRoot.querySelectorAll("[data-meter]").forEach(node => { node.style.width = `${progress}%`; });
    layoutRoot.querySelectorAll("[data-rail]").forEach(node => { node.hidden = !next.has_manual_goals || !next.show_bar; });
    root.hidden = false;
  }

  function demoSettings() {
    return { configured: true, source: "manual", league: query.get("league") || "A2",
      fragments: safeInt(query.get("fragments"), 0, 3, 1), diamonds: safeInt(query.get("diamonds"), 0, 2_000_000_000, 23900),
      maintenance_threshold: safeInt(query.get("maintenance"), 0, 2_000_000_000, 18000),
      fragment_threshold: safeInt(query.get("fragment_goal"), 1, 2_000_000_000, 40000),
      style: query.get("style") || "A", accent_color: "", scale: 100, x: 50, y: 16, opacity: 100, show_bar: true, show_goal: true, updated_at: 1 };
  }

  async function snapshot() {
    if (key.length < 32 || key.length > 100) return;
    try {
      const response = await fetch(`/api/public-overlays/live-league/snapshot?key=${encodeURIComponent(key)}`, { cache: "no-store" });
      if (!response.ok) return;
      const data = await response.json();
      currentLiveState = data.live_state || null;
      render(data.settings, currentLiveState);
    } catch { /* Retry on the next connection or settings event. */ }
  }

  function connect() {
    if (preview || key.length < 32 || key.length > 100 || socket) return;
    const protocol = location.protocol === "https:" ? "wss:" : "ws:";
    socket = new WebSocket(`${protocol}//${location.host}/overlay-browser?overlay=live-league&key=${encodeURIComponent(key)}`);
    socket.addEventListener("open", () => { void snapshot(); });
    socket.addEventListener("message", event => {
      let message;
      try { message = JSON.parse(event.data); } catch { return; }
      if (message?.type === "live_league_settings") render(message.settings, currentLiveState);
      if (message?.type === "live_league_state") {
        currentLiveState = message.state || null;
        void snapshot();
      }
    });
    socket.addEventListener("close", () => { socket = null; setTimeout(connect, 3000); });
  }

  if (demo) {
    render(demoSettings(), null, true);
    if (preview) window.addEventListener("message", event => {
      if (event.origin !== location.origin || event.data?.type !== "live-league-preview-settings") return;
      render({ ...event.data.settings, configured: Boolean(event.data.settings?.league) }, null, true);
    });
  } else {
    connect();
  }
})();
