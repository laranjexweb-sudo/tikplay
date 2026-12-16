(() => {
  const params = new URLSearchParams(location.search);
  const demo = params.get("demo") === "1" || params.get("preview") === "1";
  const token = params.get("key") || "";
  if (token || params.has("overlay")) {
    document.documentElement.classList.add("public-overlay");
    document.body.classList.add("overlay");
  }
  if (!token && !demo) return;

  if (demo) {
    const widget = document.querySelector(".widget");
    if (widget) {
      widget.style.width = "min(72vw,64vh)";
      widget.style.right = "50%";
      widget.style.bottom = "calc(50% + 40px)";
      widget.style.transform = "translate(50%,50%)";
    }
    addEventListener("message", event => {
      if (event.origin !== location.origin || event.data?.type !== "diamond-tree-settings") return;
      window.TikPlayChristmas?.setDiamondsPerLight(event.data.diamonds_per_light);
      window.TikPlayChristmas?.setSleighMinimum(event.data.sleigh_min_diamonds);
    });
    window.TikPlayChristmas?.setDiamondsPerLight(500);
    window.TikPlayChristmas?.setSleighMinimum(500);
    window.TikPlayChristmas?.demo();
    return;
  }

  let socket = null;
  let stopped = false;
  let ready = false;
  let syncing = false;
  const pending = [];

  function receive(message) {
    if (message?.type === "reset") {
      if (!ready) {
        if (pending.length < 200) pending.push(message);
        return;
      }
      window.TikPlayChristmas?.restore({ total_diamonds: 0, gifts: [], event_ids: [] }, message.diamonds_per_light, message.sleigh_min_diamonds);
      return;
    }
    if (message?.type === "settings") {
      window.TikPlayChristmas?.setDiamondsPerLight(message.diamonds_per_light);
      window.TikPlayChristmas?.setSleighMinimum(message.sleigh_min_diamonds);
      return;
    }
    if (message?.type === "gift_image") {
      if (!ready) {
        if (pending.length < 200) pending.push(message);
        return;
      }
      window.TikPlayChristmas?.setGiftImage(message);
      return;
    }
    if (message?.type !== "gift") return;
    if (!ready) {
      if (pending.length < 200) pending.push(message);
      return;
    }
    window.TikPlayChristmas?.event(message);
  }

  async function syncSnapshot() {
    if (syncing) return;
    syncing = true;
    ready = false;
    try {
      const response = await fetch(`/api/public-overlays/diamond-tree/snapshot?key=${encodeURIComponent(token)}`, { cache: "no-store" });
      if (!response.ok) throw new Error("Snapshot indisponível");
      const data = await response.json();
      if (data.success) window.TikPlayChristmas?.restore(data.state, data.settings?.diamonds_per_light, data.settings?.sleigh_min_diamonds);
    } catch {
      // A fonte continua recebendo os próximos presentes mesmo sem snapshot.
    } finally {
      ready = true;
      syncing = false;
      for (const message of pending.splice(0)) receive(message);
    }
  }

  function connect() {
    if (stopped) return;
    const protocol = location.protocol === "https:" ? "wss:" : "ws:";
    const url = `${protocol}//${location.host}/overlay-browser?overlay=diamond-tree&key=${encodeURIComponent(token)}`;
    socket = new WebSocket(url);
    socket.onopen = () => { void syncSnapshot(); };
    socket.onmessage = event => {
      try { receive(JSON.parse(event.data)); } catch {}
    };
    socket.onclose = event => {
      if (!stopped && event.code !== 1008) setTimeout(connect, 2500);
    };
  }

  addEventListener("pagehide", () => {
    stopped = true;
    pending.length = 0;
    socket?.close();
  }, { once: true });
  connect();
})();
