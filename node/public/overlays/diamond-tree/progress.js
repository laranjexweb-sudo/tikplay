"use strict";

(() => {
  const params = new URLSearchParams(location.search);
  const token = params.get("key") || "";
  const demo = params.get("demo") === "1";
  const fill = document.getElementById("treeProgressFill");
  const diamondsText = document.getElementById("treeProgressDiamonds");
  const headline = document.querySelector(".headline");
  const widget = document.querySelector(".progress-widget");
  const progressBar = document.querySelector('[role="progressbar"]');
  let diamondsPerLight = 500;
  let sleighMinimum = 500;
  let totalDiamonds = 0;
  let ready = false;
  let syncing = false;
  let stopped = false;
  let wasComplete = false;
  let celebrationTimer = 0;
  let socket = null;
  let deliveryQueue = [];
  let deliveryGeneration = 0;
  let deliveryRunning = false;
  const seenEvents = new Set();
  const pending = [];

  function normalizeDiamondsPerLight(value, fallback = 500) {
    const parsed = Math.floor(Number(value));
    return Number.isSafeInteger(parsed) && parsed > 0 ? Math.min(1000000, parsed) : fallback;
  }

  function targetDiamonds() {
    return diamondsPerLight * 24;
  }

  function normalizeSleighMinimum(value, fallback = 500) {
    const parsed = Math.floor(Number(value));
    return Number.isSafeInteger(parsed) && parsed > 0 ? Math.min(1000000, parsed) : fallback;
  }

  function clearDeliveries() {
    deliveryGeneration += 1;
    deliveryQueue = [];
    deliveryRunning = false;
  }

  function addDiamonds(amount) {
    totalDiamonds = Math.min(Number.MAX_SAFE_INTEGER, totalDiamonds + amount);
    render();
  }

  function wait(milliseconds) {
    return new Promise(resolve => setTimeout(resolve, milliseconds));
  }

  async function drainDeliveries() {
    if (deliveryRunning) return;
    deliveryRunning = true;
    const generation = deliveryGeneration;
    while (deliveryQueue.length && generation === deliveryGeneration) {
      const job = deliveryQueue.shift();
      await wait(4500); // O trenó solta o presente após os dois trechos do voo.
      if (generation !== deliveryGeneration) break;
      addDiamonds(job.amount);
      await wait(1500); // Mantém o ritmo da fila serial do trenó.
    }
    if (generation === deliveryGeneration) {
      deliveryRunning = false;
      if (deliveryQueue.length) void drainDeliveries();
    }
  }

  function setDemoProgress() {
    totalDiamonds = Math.floor(targetDiamonds() * 0.768);
  }

  function render() {
    const target = targetDiamonds();
    const percentage = target > 0 ? Math.min(100, Math.floor((totalDiamonds / target) * 100)) : 0;
    const complete = totalDiamonds >= target;
    fill.style.width = `${percentage}%`;
    diamondsText.textContent = `${totalDiamonds.toLocaleString("pt-BR")} / ${target.toLocaleString("pt-BR")} DIAMANTES`;
    progressBar.setAttribute("aria-valuenow", String(percentage));
    headline.textContent = complete ? "ÁRVORE DE NATAL ILUMINADA! OBRIGADO!" : "ILUMINE MINHA ÁRVORE DE NATAL!";
    widget.classList.toggle("complete", complete);
    if (complete && !wasComplete) {
      widget.classList.remove("celebrating");
      void widget.offsetWidth;
      widget.classList.add("celebrating");
      clearTimeout(celebrationTimer);
      celebrationTimer = setTimeout(() => widget.classList.remove("celebrating"), 2800);
    }
    wasComplete = complete;
  }

  function restore(state = {}, settings = {}) {
    clearDeliveries();
    diamondsPerLight = normalizeDiamondsPerLight(settings.diamonds_per_light);
    sleighMinimum = normalizeSleighMinimum(settings.sleigh_min_diamonds);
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
      diamondsPerLight = normalizeDiamondsPerLight(message.diamonds_per_light, diamondsPerLight);
      sleighMinimum = normalizeSleighMinimum(message.sleigh_min_diamonds, sleighMinimum);
      totalDiamonds = 0;
      seenEvents.clear();
      clearDeliveries();
      render();
      return;
    }
    if (message?.type === "settings") {
      diamondsPerLight = normalizeDiamondsPerLight(message.diamonds_per_light);
      sleighMinimum = normalizeSleighMinimum(message.sleigh_min_diamonds, sleighMinimum);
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
    if (message.id) {
      seenEvents.add(String(message.id));
      if (seenEvents.size > 1500) seenEvents.delete(seenEvents.values().next().value);
    }
    const amount = unit * quantity;
    if (message.id && amount >= sleighMinimum) {
      const key = String(message.giftId || message.giftName || message.id);
      const queued = deliveryQueue.find(job => job.key === key);
      if (queued) queued.amount = Math.min(Number.MAX_SAFE_INTEGER, queued.amount + amount);
      else deliveryQueue.push({ key, amount });
      void drainDeliveries();
    } else {
      addDiamonds(amount);
    }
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
    setDemoProgress();
    render();
    addEventListener("message", event => {
      if (event.origin !== location.origin || event.data?.type !== "diamond-tree-settings") return;
      diamondsPerLight = normalizeDiamondsPerLight(event.data.diamonds_per_light);
      setDemoProgress();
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
    clearDeliveries();
    socket?.close();
  }, { once: true });
  connect();
})();
