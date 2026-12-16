(() => {
  const params = new URLSearchParams(location.search);
  const publicKey = params.get('key') || '';
  const overlayId = 'presenter-level-v2';
  const previewMode = params.get('preview') === '1' || params.get('demo') === '1';
  const stage = document.getElementById('overlayStage');
  const axes = ['gifter', 'fanclub'];
  const frames = new Map();
  const queue = [];
  const defaultLayout = { x: 50, y: 50, scale: 1 };
  const animationDuration = 8200;
  const levelUpSound = new Audio('/overlays/presenter-level/assets/level-up-fanfare.wav?v=20261216-v1');
  levelUpSound.preload = 'auto';
  levelUpSound.volume = 0.72;
  let layout = { ...defaultLayout };
  let socket = null;
  let closing = false;
  let playing = false;
  let previewSoundPlayed = false;

  function applyLayout(value = {}) {
    layout = {
      x: Math.max(0, Math.min(100, Number(value.x ?? defaultLayout.x))),
      y: Math.max(0, Math.min(100, Number(value.y ?? defaultLayout.y))),
      scale: Math.max(0.5, Math.min(2, Number(value.scale ?? defaultLayout.scale))),
    };
    for (const frame of frames.values()) {
      frame.element.style.left = `${layout.x}%`;
      frame.element.style.top = `${layout.y}%`;
      frame.element.style.transform = `translate(-50%, -50%) scale(${layout.scale})`;
    }
  }

  function frameFor(axis) {
    if (!axes.includes(axis)) return null;
    if (frames.has(axis)) return frames.get(axis);

    const element = document.createElement('iframe');
    element.className = 'presenter-level-frame';
    element.title = axis === 'fanclub' ? 'Animação de nível da comunidade' : 'Animação de nível do presenteador';
    element.setAttribute('aria-hidden', 'true');
    element.setAttribute('allowtransparency', 'true');
    element.allow = 'autoplay';
    element.style.display = 'none';
    element.style.backgroundColor = 'transparent';
    const file = axis === 'fanclub' ? 'community.html' : 'gifter.html';
    const frame = { element, ready: false, loading: null };
    frame.loading = new Promise(resolve => {
      element.addEventListener('load', () => {
        frame.ready = true;
        const documentRoot = element.contentDocument?.documentElement;
        const documentBody = element.contentDocument?.body;
        if (documentRoot) documentRoot.style.backgroundColor = 'transparent';
        if (documentBody) documentBody.style.backgroundColor = 'transparent';
        resolve();
      }, { once: true });
      element.src = `/overlays/presenter-level/variants/${file}?overlay=1&rev=20261211-v3`;
    });
    stage.append(element);
    frames.set(axis, frame);
    applyLayout(layout);
    return frame;
  }

  const chapterFor = level => Math.max(1, Math.min(6, Math.floor((Math.max(1, Number(level) || 1) - 1) / 10) + 1));

  function variantPayload(event) {
    const before = Number(event.before);
    const after = Number(event.after);
    const common = {
      username: String(event.nickname || event.user || 'Usuário'),
      avatarUrl: String(event.avatar || ''),
      fromLevel: before,
      toLevel: after,
    };
    if (event.axis === 'fanclub') {
      return { ...common, fromChapter: chapterFor(before), toChapter: chapterFor(after) };
    }
    return { ...common, fromTier: chapterFor(before), toTier: chapterFor(after) };
  }

  async function playNext() {
    if (playing || closing) return;
    playing = true;
    try {
      while (queue.length && !closing) {
        const item = queue.shift();
        const frame = frameFor(item.axis);
        if (!frame) continue;
        await frame.loading;
        if (closing) break;
        for (const other of frames.values()) other.element.style.display = 'none';
        frame.element.style.display = 'block';
        if (!previewMode || !previewSoundPlayed) {
          levelUpSound.pause();
          levelUpSound.currentTime = 0;
          const soundPlayback = levelUpSound.play();
          if (soundPlayback && typeof soundPlayback.catch === 'function') soundPlayback.catch(() => {});
          previewSoundPlayed = true;
        }
        frame.element.contentWindow?.postMessage({ type: 'tikplay:presenter-level', payload: item.payload }, location.origin);
        await new Promise(resolve => setTimeout(resolve, animationDuration));
        if (previewMode && !closing) {
          await new Promise(resolve => setTimeout(resolve, 40));
          queue.push(item);
        } else {
          frame.element.style.display = 'none';
        }
      }
    } finally {
      playing = false;
      if (queue.length && !closing) void playNext();
    }
  }

  function enqueue(axis, payload) {
    if (!axes.includes(axis)) return;
    queue.push({ axis, payload });
    void playNext();
  }

  function handleMessage(message) {
    if (message.type === 'presenter_level_v2_layout') {
      applyLayout(message.layout);
      return;
    }
    if (message.type !== 'level_up' || !axes.includes(message.axis)) return;
    const before = Number(message.before);
    const after = Number(message.after);
    if (!Number.isFinite(before) || !Number.isFinite(after) || after <= before) return;
    enqueue(message.axis, variantPayload({ ...message, before, after }));
  }

  async function loadLayout() {
    const token = params.get('tk');
    if (previewMode) return;
    try {
      const response = publicKey
        ? await fetch(`/api/public-overlays/${overlayId}/snapshot?key=${encodeURIComponent(publicKey)}`, { cache: 'no-store' })
        : token
          ? await fetch('/api/presenter-level-v2/layout', { headers: { Authorization: `Bearer ${token}` }, cache: 'no-store' })
          : null;
      if (!response?.ok) return;
      const data = await response.json();
      if (data.success) applyLayout(data.layout);
    } catch {}
  }

  function connect() {
    const token = params.get('tk');
    if ((!token && !publicKey) || closing) return;
    const protocol = location.protocol === 'https:' ? 'wss' : 'ws';
    const path = publicKey
      ? `/overlay-browser?overlay=${overlayId}&key=${encodeURIComponent(publicKey)}`
      : `/browser?token=${encodeURIComponent(token)}`;
    socket = new WebSocket(`${protocol}://${location.host}${path}`);
    socket.onmessage = event => {
      try { handleMessage(JSON.parse(event.data)); } catch {}
    };
    socket.onclose = event => {
      if (!closing && event.code !== 1008) setTimeout(connect, 2500);
    };
  }

  function startPreview() {
    const axis = params.get('axis') === 'fanclub' ? 'fanclub' : 'gifter';
    const before = Number(params.get('from') || (axis === 'fanclub' ? 14 : 29));
    const after = Number(params.get('to') || (axis === 'fanclub' ? 15 : 30));
    const payload = {
      username: params.get('user') || 'PEU',
      avatarUrl: params.get('avatar') || '',
      fromLevel: before,
      toLevel: after,
    };
    if (axis === 'fanclub') {
      payload.fromChapter = chapterFor(before);
      payload.toChapter = chapterFor(after);
    } else {
      payload.fromTier = chapterFor(before);
      payload.toTier = chapterFor(after);
    }
    enqueue(axis, payload);
  }

  addEventListener('message', event => {
    if (event.origin !== location.origin) return;
    if (event.data?.type === 'presenter-level-v2-layout') applyLayout(event.data.layout);
  });
  addEventListener('resize', () => applyLayout(layout));
  addEventListener('pagehide', () => {
    closing = true;
    queue.length = 0;
    socket?.close();
  }, { once: true });

  applyLayout();
  if (previewMode) startPreview();
  else void loadLayout().finally(connect);
})();
