"use strict";

(() => {
  const params = new URLSearchParams(location.search);
  const token = params.get("key") || "";
  const demo = params.get("demo") === "1";
  const fill = document.getElementById("treeProgressFill");
  const percentText = document.getElementById("treeProgressPercent");
  const diamondsText = document.getElementById("treeProgressDiamonds");
  const lightsText = document.getElementById("treeProgressLights");
  const progressBar = document.querySelector('[role="progressbar"]');
  let diamondsPerLight = 500;
  let totalDiamonds = 0;
  let ready = false;
  let syncing = false;
  let stopped = false;
  let socket = null;
  const seenEvents = new Set();
  const pending = [];

  function render() {
    const target = diamondsPerLight * 24;
    const percentage = target > 0 ? Math.min(100, Math.floor((totalDiamonds / target) * 100)) : 0;
    const lights = Math.min(24, Math.floor(totalDiamonds / diamondsPerLight));
    fill.style.width = `${percentage}%`;
    percentText.textContent = `${percentage}%`;
    diamondsText.textContent = `${totalDiamonds.toLocaleString("pt-BR")} / ${target.toLocaleString("pt-BR")} diamantes`;
    lightsText.textContent = `${lights}/24 luzes`;
    progressBar.setAttribute("aria-valuenow", String(percentage));
  }

  function restore(state = {}, settings = {}) {
    diamondsPerLight = Math.max(1, Math.floor(Number(settings.diamonds_per_light) || 500));
    totalDiamonds = Math.max(0, Math.floor(Number(state.total_diamonds) || 0));
    seenEvents.clear();
    for (const id of Array.isArray(state.event_ids) ? state.event_ids : []) {
      seenEvents.add(String(id));
    }
    render();
  }

  function receive(message) {
    if (message?.type === "reset") {
      if (!ready) {
        if (pending.length < 200) pending.push(message);
        return;
      }
      diamondsPerLight = Math.max(1, Math.floor(Number(message.diamonds_per_light) || diamondsPerLight));
      totalDiamonds = 0;
      seenEvents.clear();
      render();
      return;
    }
    if (message?.type === "settings") {
      diamondsPerLight = Math.max(1, Math.floor(Number(message.diamonds_per_light) || 500));
      render();
      return;
    }
    if (message?.type !== "gift") return;
    if (!ready) {
      if (pending.length < 200) pending.push(message);
      return;
    }
    if (message.id && seenEvents.has(String(message.id))) return;
    const unit = Math.max(0, Math.floor(Number(message.diamonds) || 0));
    const quantity = Math.max(1, Math.floor(Number(message.quantity) || 1));
    if (!unit || !Number.isSafeInteger(unit * quantity)) return;
    totalDiamonds = Math.min(Number.MAX_SAFE_INTEGER, totalDiamonds + unit * quantity);
    if (message.id) {
      seenEvents.add(String(message.id));
      if (seenEvents.size > 1500) seenEvents.delete(seenEvents.values().next().value);
    }
    render();
  }

  async function syncSnapshot() {
    if (syncing) return;
    syncing = true;
    ready = false;
    try {
      const response = await fetch(`/api/public-overlays/diamond-tree-progress/snapshot?key=${encodeURIComponent(token)}`, { cache: "no-store" });
      if (!response.ok) throw new Error("Snapshot indisponível");
      const data = await response.json();
      if (data.success) restore(data.state, data.settings);
    } catch {
      // A barra permanece recebendo os eventos posteriores pelo WebSocket.
    } finally {
      ready = true;
      syncing = false;
      for (const message of pending.splice(0)) receive(message);
    }
  }

  function connect() {
    if (stopped) return;
    const protocol = location.protocol === "https:" ? "wss:" : "ws:";
    socket = new WebSocket(`${protocol}//${location.host}/overlay-browser?overlay=diamond-tree-progress&key=${encodeURIComponent(token)}`);
    socket.onopen = () => { void syncSnapshot(); };
    socket.onmessage = event => {
      try { receive(JSON.parse(event.data)); } catch {}
    };
    socket.onclose = event => {
      if (!stopped && event.code !== 1008) setTimeout(connect, 2500);
    };
  }

  if (demo) {
    totalDiamonds = 9216;
    render();
    addEventListener("message", event => {
      if (event.origin !== location.origin || event.data?.type !== "diamond-tree-settings") return;
      diamondsPerLight = Math.max(1, Math.floor(Number(event.data.diamonds_per_light) || 500));
      render();
    });
    return;
  }
  if (!token) {
    render();
    return;
  }

  addEventListener("pagehide", () => {
    stopped = true;
    pending.length = 0;
    socket?.close();
  }, { once: true });
  connect();
})();
