const params = new URLSearchParams(location.search);
const publicKey = params.get('key') || '';
const rawToken = params.get('tk') || localStorage.getItem('token') || '';
const token = String(rawToken).split('?')[0].split('&')[0];
const root = document.querySelector('[data-fountain]');
const demo = params.get('demo') === '1';
const controlPreview = params.get('preview') === '1';
const heartSvg = '<svg viewBox="0 0 32 32" aria-hidden="true"><path class="heart-shadow" d="M16 29 3 16C-5 7 7-3 16 6c9-9 21 1 13 10Z" transform="translate(1.4 1.4)"/><path d="M16 29 3 16C-5 7 7-3 16 6c9-9 21 1 13 10Z"/></svg>';
const MAX_PARTICLES = 48;
let closing = false;
let demoTimer;
let lastReportedConnection = '';
let fountainConfig = { animation: 'float', heart_colors: ['#ff4d6d'] };

function reportConnection(state, code = null) {
  if (!controlPreview || lastReportedConnection === `${state}:${code || ''}`) return;
  lastReportedConnection = `${state}:${code || ''}`;
  window.opener?.postMessage({
    type: 'likes-overlay-connection-status', version: 'fountain', state, code
  }, location.origin);
}

function applyFountainConfig(config = {}) {
  fountainConfig = {
    animation: ['float', 'rise', 'pop', 'sway'].includes(config.animation) ? config.animation : 'float',
    heart_colors: Array.isArray(config.heart_colors) && config.heart_colors.length
      ? config.heart_colors.filter(color => /^#[0-9a-f]{6}$/i.test(color)).slice(0, 5)
      : ['#ff4d6d']
  };
  root.dataset.animation = fountainConfig.animation;
}
async function loadFountainConfig() {
  if (demo) return;
  try {
    const response = publicKey
      ? await fetch(`/api/public-overlays/likes-fountain/snapshot?key=${encodeURIComponent(publicKey)}`, { cache: 'no-store' })
      : token ? await fetch('/api/likes-overlay/layout?version=v3', { headers: { Authorization: `Bearer ${token}` }, cache: 'no-store' }) : null;
    if (!response) return;
    if (!response.ok) return;
    const data = await response.json();
    if (data.success) applyFountainConfig(data.layout);
  } catch { /* mantém as cores e animação padrão */ }
}

function random(min, max) { return min + Math.random() * (max - min); }
function addParticle(kind, item, x, options = {}) {
  if (root.childElementCount >= MAX_PARTICLES) return;
  const particle = document.createElement('span');
  particle.className = `fountain-particle fountain-${kind}`;
  particle.style.setProperty('--particle-x', `${x}%`);
  particle.style.setProperty('--particle-size', kind === 'avatar' ? '2.75rem' : `${random(1.15, 1.9)}rem`);
  particle.style.setProperty('--particle-duration', `${random(4.4, 6.6)}s`);
  particle.style.setProperty('--particle-drift', `${random(-9, 9)}vw`);
  if (kind === 'heart') {
    const colors = fountainConfig.heart_colors;
    particle.style.setProperty('--particle-color', options.color || colors[Math.floor(Math.random() * colors.length)]);
    particle.innerHTML = heartSvg;
  } else {
    const label = String(item.nickname || item.user || '?').trim();
    particle.setAttribute('aria-label', label);
    const imageUrl = safeAvatar(item.avatar);
    if (imageUrl) {
      const image = new Image();
      image.alt = '';
      image.src = imageUrl;
      image.onerror = () => { particle.textContent = label.slice(0, 1).toUpperCase(); };
      particle.append(image);
    } else {
      particle.textContent = label.slice(0, 1).toUpperCase();
    }
  }
  root.append(particle);
  particle.addEventListener('animationend', () => particle.remove(), { once: true });
  window.setTimeout(() => particle.remove(), 8000);
}
function safeAvatar(value) {
  if (!value) return '';
  try {
    const url = new URL(value, location.origin);
    return ['https:', 'http:'].includes(url.protocol) ? url.href : '';
  } catch { return ''; }
}
function burst(item, amount) {
  const x = random(12, 88);
  addParticle('avatar', item, x);
  const heartCount = Math.min(8, Math.max(1, Math.ceil(Math.sqrt(amount))));
  for (let index = 0; index < heartCount; index += 1) {
    window.setTimeout(() => addParticle('heart', item, Math.max(4, Math.min(96, x + random(-10, 10)))), index * 90);
  }
}
function connect(socketToken = rawToken, retriedWithCleanToken = false) {
  if (!publicKey && !socketToken) { reportConnection('token-missing', 'OVERLAY_TOKEN_MISSING'); return; }
  const protocol = location.protocol === 'https:' ? 'wss' : 'ws';
  reportConnection('connecting');
  let socket;
  try {
    const wsPath = publicKey ? `/overlay-browser?overlay=likes-fountain&key=${encodeURIComponent(publicKey)}` : `/browser?token=${encodeURIComponent(socketToken)}`;
    socket = new WebSocket(`${protocol}://${location.host}${wsPath}`);
  } catch {
    reportConnection('failed', 'OVERLAY_WS_START_FAILED');
    return;
  }
  socket.onopen = () => reportConnection('connected');
  socket.onmessage = event => {
    try {
      const message = JSON.parse(event.data);
      if (message.type === 'likes_overlay_layout' && message.version === 'v3') { applyFountainConfig(message.layout); return; }
      if (message.type !== 'likes_activity') return;
      const activity = message.activity || message;
      const amount = Math.max(1, Number(activity.like_count ?? activity.count) || 1);
      burst(activity, amount);
    } catch { /* ignora mensagens de outros módulos */ }
  };
  socket.onclose = event => {
    if (closing) return;
    if (event.code === 1008) {
      if (publicKey) { reportConnection('auth-failed', 'OVERLAY_WS_AUTH_FAILED'); return; }
      if (!retriedWithCleanToken && token && token !== socketToken) {
        reportConnection('retrying', 'OVERLAY_WS_AUTH_RETRY');
        window.setTimeout(() => connect(token, true), 0);
        return;
      }
      reportConnection('auth-failed', 'OVERLAY_WS_AUTH_FAILED');
      return;
    }
    reportConnection('reconnecting', 'OVERLAY_WS_DISCONNECTED');
    window.setTimeout(() => connect(token || socketToken, true), 3000);
  };
  window.addEventListener('pagehide', () => {
    closing = true;
    reportConnection('closed');
    socket.close();
  }, { once: true });
}
window.addEventListener('message', event => {
  if (event.origin !== location.origin || event.data?.type !== 'likes-overlay-preview-config') return;
  applyFountainConfig(event.data.layout);
});
if (demo) {
  const samples = [
    { user: 'preview-a', nickname: 'Ana' },
    { user: 'preview-b', nickname: 'Bruno' },
    { user: 'preview-c', nickname: 'Carla' }
  ];
  demoTimer = window.setInterval(() => burst(samples[Math.floor(Math.random() * samples.length)], Math.ceil(random(1, 12))), 620);
} else {
  loadFountainConfig();
  connect();
}
window.addEventListener('pagehide', () => window.clearInterval(demoTimer), { once: true });
