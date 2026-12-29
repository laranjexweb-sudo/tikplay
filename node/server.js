require("dotenv").config();
const express = require("express");
const http = require("http");
const crypto = require("crypto");
const { WebSocketServer } = require("ws");
const { tenants, emptyGameState, getTenant, broadcastToClients, broadcastLog, registerLogPersister, recordClientDelivery } = require("./lib/ws");
const { featureAllowed } = require("./lib/feature-access");
const path = require("path");
const fs = require("fs");
const { spawn } = require("child_process");
const multer = require("multer");

const db = require("./db");
const { createDiamondTreeService } = require("./lib/diamond-tree");
const diamondTree = createDiamondTreeService(db);
const { createGiftGalleryService } = require("./lib/gift-gallery");
const giftGallery = createGiftGalleryService(db);
const auth = require("./auth");
const corda = require("./lib/corda");
const contextoPublic = require("./routes/contexto");
const { createQuizService } = require("./lib/quiz-live");

const logstore = require("./lib/logstore");
const interactions = require("./lib/interactions");
const levels = require("./lib/levels");
const actionAlerts = require("./lib/action-alerts");
const sessionGuard = require("./lib/session-guard");
const liveLikesState = require("./lib/live-likes-state");
const { broadcastOverlayEvent } = require("./lib/public-overlays");
const liveLikesPersistTimers = new Map();
const liveLeagueUpdateLogAt = new Map();
function persistLiveLikesState(tenant) {
  if (!tenant) return;
  const timer = liveLikesPersistTimers.get(tenant.id);
  if (timer) clearTimeout(timer);
  liveLikesPersistTimers.delete(tenant.id);
  const snapshot = liveLikesState.serializeState(tenant);
  if (!snapshot) return;
  try {
    db.saveLiveLikesState(tenant.id, snapshot);
  } catch (error) {
    console.error("[live-likes] persistence failed:", error && error.name || "Error");
  }
}
function scheduleLiveLikesStatePersistence(tenant) {
  if (!tenant) return;
  const previous = liveLikesPersistTimers.get(tenant.id);
  if (previous) clearTimeout(previous);
  const timer = setTimeout(() => {
    liveLikesPersistTimers.delete(tenant.id);
    persistLiveLikesState(tenant);
  }, 1000);
  if (timer.unref) timer.unref();
  liveLikesPersistTimers.set(tenant.id, timer);
}
const metrics = require("./lib/metrics");
const monitor = require("./lib/monitor");
const monitorSse = require("./lib/monitor-sse");
const { processLog } = require("./lib/process-log");
const { installShutdownSignalLogging } = require("./lib/process-shutdown");
const integrationSecrets = require("./lib/integration-secrets");
const checkoutConfig = require("./lib/checkout-config");
const apiCosts = require("./lib/api-costs");
let publicOverlayService = null;

// Create the cost-metering tables before the Python daemon starts. Python writes
// only request dimensions/usage; tariff history and reports remain admin-owned.
apiCosts.ensureSchema(db.db);

// Persiste cada log no ponto único de entrega (daemon/servidor); mantém o contrato legado
// {type:"log", text, game, level} e adiciona metadados estruturados/correlação.
registerLogPersister((tenantId, item, tenant) => {
  const entry = logstore.append(tenantId, item, item.session_id || (tenant && tenant.activeDaemonSessionId) || null);
  logstore.maybePrune();
  return entry;
});
try {
  db.pruneLogEntries();
} catch (e) {}
try {
  const redacted = logstore.redactLegacyHistory();
  if (redacted) processLog({ category: "notice", level: "info", event: "logs.legacy.redacted",
    message: "Mensagens legadas com conteúdo privado foram redigidas do histórico.",
    details: { entries_redacted: redacted } });
  const normalized = logstore.normalizeLegacyHistory();
  if (normalized) processLog({ category: "notice", level: "info", event: "logs.legacy.normalized",
    message: "Categorias e níveis legados foram normalizados no histórico.",
    details: { entries_normalized: normalized } });
} catch (e) {
  processLog({ category: "error", level: "error", event: "logs.legacy.redaction_failed",
    message: "Não foi possível aplicar a limpeza de privacidade aos logs legados.",
    code: "LOG_REDACTION_FAILED", details: { error_type: e && e.name || "Error" } });
}
// Retenção de interações (detalhe/agregados/comentários) no boot e periódica.
try { interactions.startRetention(); } catch (e) {}

const HTTP_PORT = process.env.PORT || 3100;
const defaultPythonPath = "C:\\Users\\djlar\\AppData\\Local\\Programs\\Python\\Python312\\python.exe";
const PYTHON_BIN = process.env.PYTHON_BIN || (fs.existsSync(defaultPythonPath) ? defaultPythonPath : "python");
const SERVICE_PATH = path.join(__dirname, "..", "python", "service.py");

const app = express();

// ---------------- URLs amigaveis ----------------

const PUBLIC_DIR = path.join(__dirname, "public");
const TIKPLAY_DATA_DIR = path.resolve(process.env.TIKPLAY_DATA_DIR || path.join(__dirname, "data"));
const GIFT_IMAGES_DIR = path.resolve(process.env.TIKPLAY_GIFT_IMAGES_DIR || path.join(TIKPLAY_DATA_DIR, "gift-images"));
fs.mkdirSync(GIFT_IMAGES_DIR, { recursive: true });
const FRIENDLY_PAGES = {
  "/painel": "control-panel.html",
  "/sons-mobile": "mobile-sounds.html",
  "/admin": "admin.html",
  "/login": "login.html",
  "/register": "login.html",
  "/cadastro": "login.html",
  "/jogo": "web-game.html",
  "/ranking": "obs-ranking.html",
  "/batalha": "batalha.html",
  "/caca-palavra": "caca-palavra.html",
  "/bichinho": "bichinho.html",
  "/bichinho-overlay": "bichinho-overlay.html",
  "/tres-pontinhos": "tres-pontinhos.html",
  "/duelo": "duelo.html",
  "/corda": "corda.html",
  "/contexto": "contexto.html",
  "/quiz-live": "quiz-live.html",
  "/docs": "docs.html",
  "/suporte": "support.html",
  "/ajuda": "help.html",
};
const LEGACY_PAGES = {
  "/control-panel.html": "/painel",
  "/admin.html": "/admin",
  "/login.html": "/login",
  "/web-game.html": "/jogo",
  "/obs-ranking.html": "/ranking",
};

app.get("/", (req, res) => {
  // No dominio publico (apex) a raiz serve o site institucional; no painel
  // mantem o comportamento antigo (redireciona para o login).
  const host = String(req.headers.host || "").split(":")[0].toLowerCase();
  if (host === "tikplay.com.br" || host === "www.tikplay.com.br") {
    return res.sendFile(path.join(PUBLIC_DIR, "site", "index.html"));
  }
  return res.redirect("/login");
});
const NO_CACHE_ROUTES = new Set(["/admin", "/corda", "/duelo", "/painel", "/sons-mobile", "/caca-palavra", "/batalha", "/tres-pontinhos", "/bichinho", "/bichinho-overlay", "/jogo", "/ranking", "/contexto", "/quiz-live"]);
for (const [route, file] of Object.entries(FRIENDLY_PAGES)) {
  app.get(route, (req, res) => {
    if (route === "/sons-mobile" && req.path === route) return res.redirect(301, `${route}/`);
    if (NO_CACHE_ROUTES.has(route)) {
      res.set("Cache-Control", "no-cache, no-store, must-revalidate");
    }
    res.sendFile(path.join(PUBLIC_DIR, file));
  });
}
for (const [legacy, target] of Object.entries(LEGACY_PAGES)) {
  app.get(legacy, (req, res) => res.redirect(301, target));
}

app.use(express.json());
// O catálogo usa um único diretório canônico para ícones persistentes.
app.use("/gift-images", express.static(GIFT_IMAGES_DIR, { maxAge: "1d", fallthrough: false }));
app.use(express.static(PUBLIC_DIR));
express.static.mime.define({ "image/webp": ["webp"] });
app.get("/sons-mobile/manifest.json", (req, res) => res.sendFile(path.join(PUBLIC_DIR, "mobile-sounds-manifest.json")));
app.get("/sons-mobile/sw.js", (req, res) => {
  res.set("Service-Worker-Allowed", "/sons-mobile/");
  res.type("application/javascript").sendFile(path.join(PUBLIC_DIR, "mobile-sounds-sw.js"));
});
app.use("/duelo-audio", express.static(path.join(__dirname, "public", "duelo-audio")));
fs.mkdirSync(path.join(__dirname, "public", "duelo-audio"), { recursive: true });
fs.mkdirSync(path.join(__dirname, "public", "duelo-audio", "_system"), { recursive: true });
app.use("/alert-audio", express.static(path.join(__dirname, "public", "alert-audio"), { maxAge: "1d" }));
app.use("/vendor", express.static(path.join(__dirname, "vendor")));

// ---------------- Telemetria de atividade (Super Admin) ----------------
// Sinaliza "ultima acao operacional do cliente" (conectar/desconectar live,
// iniciar/pausar/encerrar partida). Consultar o dashboard/API NAO entra aqui:
// apenas os endpoints de acao listados em lib/admin-activity.js tocam o sinal.
const adminActivity = require("./lib/admin-activity");

function touchActivity(tenantId) {
  if (!tenantId) return;
  // Registra a acao sem criar tenant por telemetria: se a conta nao tem estado no
  // servidor (nao abriu painel/mandou comando), nao inventamos atividade.
  const tenant = tenants.get(tenantId);
  if (tenant) tenant.lastActivityAt = Date.now();
}

app.use((req, res, next) => {
  if (req.method === "POST" && adminActivity.isActivityTouchPath(req.path)) {
    try {
      const token = auth.extractToken(req);
      const payload = token ? auth.verifyToken(token) : null;
      if (payload && payload.id) touchActivity(payload.id);
    } catch (e) { /* token ausente/invalido: requireAuth decide o resto */ }
  }
  next();
});

// Instrumentacao de latencia/erros da API para o Monitor de Servidor.
// Mede apenas /api/* e NUNCA os proprios endpoints do monitor (nem o SSE),
// para nao distorcer a propria medicao.
const MONITOR_PATH_PREFIX = "/api/admin/monitor";
app.use((req, res, next) => {
  if (!req.path.startsWith("/api/") || req.path.startsWith(MONITOR_PATH_PREFIX)) return next();
  const start = process.hrtime.bigint();
  res.on("finish", () => {
    try {
      const ms = Number(process.hrtime.bigint() - start) / 1e6;
      metrics.recordRequest(ms, res.statusCode);
    } catch {}
  });
  next();
});

// Objeto `activity` do contrato do dashboard. Nao cria tenant: ausencia de
// estado => dados neutros (sem inferir uso por plano/permissao/username).
function activityForUser(tenantId) {
  return adminActivity.computeActivity(tenants.get(tenantId));
}

const httpServer = http.createServer(app);
httpServer.listen(HTTP_PORT, () => {
  processLog({ category: "connection", level: "info", event: "http.server.started", message: "Servidor HTTP iniciado.", details: { port: Number(HTTP_PORT) || HTTP_PORT } });
  processLog({ category: "connection", level: "info", event: "http.routes.ready", message: "Rotas do painel disponíveis.", details: { routes: ["/painel", "/login", "/admin"] } });
});

const wss = new WebSocketServer({ server: httpServer });
processLog({ category: "connection", level: "info", event: "websocket.server.started", message: "WebSocket compartilhando a porta HTTP.", details: { port: Number(HTTP_PORT) || HTTP_PORT } });

// Heartbeat: detecta conexoes abandonadas (navegador fechado sem close frame)
// encerrando sockets que nao respondem ao ping. Sem isso, um painel "fantasma"
// ficaria contado como online indefinidamente.
const WS_HEARTBEAT_MS = 30000;
function logOverlayWsEvent(tenant, ws, { event, level = "info", code, message, closeCode, reasonPresent, extraDetails = {} } = {}) {
  const state = ws && ws._tikplayOverlayDiagnostics;
  if (!tenant || !state) return;
  const now = Date.now();
  const details = {
    path: "/browser",
    connection_id: state.connection_id,
    connection_age_ms: Math.max(0, now - state.connected_at),
    outbound_broadcasts: state.outbound_broadcasts,
    last_event_type: state.last_event_type,
    last_event_age_ms: state.last_event_at ? Math.max(0, now - state.last_event_at) : null,
    last_pong_age_ms: state.last_pong_at ? Math.max(0, now - state.last_pong_at) : null,
  };
  if (Number.isInteger(closeCode)) details.close_code = closeCode;
  if (typeof reasonPresent === "boolean") details.close_reason_present = reasonPresent;
  if (state.heartbeat_timed_out) details.termination = "heartbeat_timeout";
  if (extraDetails && typeof extraDetails.error_type === "string") details.error_type = extraDetails.error_type.slice(0, 64);
  const trace_id = state.connection_id;
  // stdout/stderr mantém diagnóstico operacional; broadcastLog o torna visível
  // no histórico autenticado deste tenant, sem expor payloads do jogo.
  processLog({ category: "connection", level, event, message, code, trace_id, details });
  broadcastLog(tenant, { category: "connection", level, event, source: "node", message, code, trace_id, details });
}

const wsHeartbeat = setInterval(() => {
  for (const tenant of tenants.values()) {
    for (const list of [tenant.logClients, tenant.browserClients, ...(tenant.overlayClients ? tenant.overlayClients.values() : [])]) {
      for (const ws of list.slice()) {
        if (ws.isAlive === false) {
          if (ws._tikplayOverlayDiagnostics) ws._tikplayOverlayDiagnostics.heartbeat_timed_out = true;
          try { ws.terminate(); } catch (e) {}
          continue;
        }
        ws.isAlive = false;
        try { ws.ping(); } catch (e) {}
      }
    }
  }
}, WS_HEARTBEAT_MS);
if (wsHeartbeat.unref) wsHeartbeat.unref();

// ---------------- Tenants ----------------

const GIFT_TAGS_PATH = path.join(__dirname, "gift-tags.json"); // semente estática, somente fallback
const GIFT_IMAGE_MAP_PATH = path.join(__dirname, "public", "gift-image-map.json"); // semente estática, somente fallback

// Trava de seguranca: jogos so iniciam com a live ONLINE (status "connected")
function liveOnline(tenant) {
  return !!(tenant && tenant.sessionStarted && tenant.currentStatus && tenant.currentStatus.state === "connected");
}

function requireFeature(feat) {
  return (req, res, next) => {
    const user = db.getUserById(req.user.id);
    if (!user) return res.status(401).json({ success: false, error: "Usuario nao encontrado" });
    if (!featureAllowed(user, feat)) {
      return res.status(403).json({ success: false, error: "Funcionalidade nao liberada para sua conta" });
    }
    next();
  };
}

const quizLiveEngine = createQuizService({ database: db.db, getTenant, getUserByRoomCode: db.getUserByRoomCode,
  getNarrationConfig: tenantId => { const settings=readTenantSettings(tenantId); return { voice:settings.tts_voice, rate:settings.tts_rate }; },
  requestNarration: ({tenantId,matchId,questionNo,text,traceId}) => daemonSend({cmd:"quiz_narrate",tenant_id:tenantId,match_id:matchId,question_no:questionNo,text,trace_id:traceId}),
  broadcastToClients, broadcastLog, auditLog: processLog });
quizLiveEngine.registerRoutes(app, { auth, requireFeature });
quizLiveEngine.recoverTimers();

function updateGameState(tenant, msg) {
  const gs = tenant.gameState;
  switch (msg.type) {
    case "game_start":
      tenant.gameRecoveryCheckpoint = null;
      db.clearActiveGameRecovery(tenant.id);
      tenant.gameState = {
        active: true,
        game_id: msg.game_id,
        secret_length: msg.secret_length,
        secret_word: null,
        guesses: [],
        hints: [],
        finished: false,
        winner: null,
        guess_count: 0,
        hint_gifts: msg.hint_gifts || [],
        riddle_gifts: msg.riddle_gifts || [],
        current_riddle_stage: 0,
        active_gift: msg.active_gift || null,
        tension_score: msg.tension_score || 0,
        is_final_boss: !!msg.is_final_boss,
        likes_ranking: (gs && gs.likes_ranking) || [],
        likes_ranking_all: (gs && gs.likes_ranking_all) || (gs && gs.likes_ranking) || [],
        size_gift: msg.size_gift || "",
        size_revealed: !!msg.size_revealed,
        letter_gift: msg.letter_gift || "",
        first_letter: msg.first_letter || "",
        first_letter_revealed: !!msg.first_letter_revealed,
        current_riddle: null,
        display: { riddle_visible: false, ranking_view: (gs && gs.display && gs.display.ranking_view) || "live" },
        tap_meta_current: 0,
        tap_meta_total: msg.tap_meta_total || 1000,
        tap_meta_ready: false,
        settings: (gs && gs.settings) || { ...DEFAULT_SETTINGS },
      };
      break;
    case "size_revealed":
      gs.size_revealed = true;
      if (msg.secret_length) gs.secret_length = msg.secret_length;
      break;
    case "letter_revealed":
      if (msg.first_letter !== undefined) gs.first_letter = msg.first_letter;
      gs.first_letter_revealed = true;
      if (msg.secret_length) gs.secret_length = msg.secret_length;
      break;
    case "guess":
      if (msg.word) {
        const exists = gs.guesses.some(g => g.word.toLowerCase() === msg.word.toLowerCase());
        if (!exists) {
          gs.guesses.push({
            word: msg.word,
            rank: msg.rank,
            user: msg.user,
            nickname: msg.nickname || msg.user,
            avatar: msg.avatar || "",
            color: msg.color,
            is_hint: !!msg.is_hint,
            gift: msg.gift || null,
          });
          gs.guess_count = gs.guesses.length;
        }
      }
      if (msg.active_gift) {
        gs.active_gift = msg.active_gift;
      }
      if (msg.tension_score !== undefined) {
        gs.tension_score = msg.tension_score;
      }
      if (msg.is_final_boss !== undefined) {
        gs.is_final_boss = msg.is_final_boss;
      }
      break;
    case "gift_hint":
      if (msg.hint_word && !gs.hints.includes(msg.hint_word)) {
        gs.hints.push(msg.hint_word);
      }
      break;
    case "riddle_started":
      broadcastToClients(tenant.browserClients, msg);
      break;
    case "riddle_ready":
      gs.current_riddle_stage = msg.stage || gs.current_riddle_stage;
      gs.current_riddle = {
        stage: msg.stage || gs.current_riddle_stage,
        text: msg.text || "",
        audio_url: msg.audio_url || "",
        user: msg.user || "",
        nickname: msg.nickname || msg.user || "",
      };
      if (gs.display) gs.display.riddle_visible = true;
      broadcastToClients(tenant.browserClients, msg);
      break;
    case "roulette_drop":
      if (msg.active_gift) {
        gs.active_gift = msg.active_gift;
      }
      if (msg.tension_score !== undefined) {
        gs.tension_score = msg.tension_score;
      }
      if (msg.is_final_boss !== undefined) {
        gs.is_final_boss = msg.is_final_boss;
      }
      if (msg.reward_type === "hint" && msg.hint_word) {
        if (!gs.hints.includes(msg.hint_word)) {
          gs.hints.push(msg.hint_word);
        }
        const exists = gs.guesses.some(g => g.word.toLowerCase() === msg.hint_word.toLowerCase());
        if (!exists) {
          gs.guesses.push({
            word: msg.hint_word,
            rank: msg.hint_rank,
            user: msg.user,
            nickname: msg.nickname || msg.user,
            avatar: msg.avatar || "",
            color: msg.color,
            is_hint: true,
            gift: msg.gift || null,
          });
          gs.guess_count = gs.guesses.length;
        }
      } else if (msg.reward_type === "riddle_ready") {
        gs.current_riddle_stage = msg.stage || gs.current_riddle_stage;
        gs.current_riddle = {
          stage: msg.stage || gs.current_riddle_stage,
          text: msg.text || "",
          audio_url: msg.audio_url || "",
          user: msg.user || "",
          nickname: msg.nickname || msg.user || "",
        };
        if (gs.display) gs.display.riddle_visible = true;
      }
      break;
    case "likes_ranking":
      gs.likes_ranking = msg.ranking || [];
      gs.likes_ranking_all = msg.ranking_all || msg.ranking || [];
      gs.tap_meta_current = msg.tap_meta_current;
      gs.tap_meta_total = msg.tap_meta_total;
      gs.tap_meta_ready = !!msg.tap_meta_ready;
      break;
    case "tap_meta_reached":
      gs.tap_meta_reached = msg;
      gs.tap_meta_ready = !!msg.ready;
      break;
    case "game_over":
      tenant.gameRecoveryCheckpoint = null;
      db.clearActiveGameRecovery(tenant.id);
      gs.finished = true;
      gs.secret_word = msg.secret_word;
      if (msg.secret_word) gs.secret_length = msg.secret_word.length;
      gs.winner = msg.winner;
      if (Array.isArray(msg.guesses)) {
        gs.guesses = msg.guesses;
        gs.guess_count = msg.guesses.length;
      }
      gs.post_game_summary = msg.post_game_summary || null;
      break;
    case "battle_state":
      gs.battle = { active: msg.active, duration: msg.duration, remaining: msg.remaining, leaders: msg.leaders || null };
      break;
    case "battle_tick":
      gs.battle = { ...(gs.battle || {}), active: true, remaining: msg.remaining, duration: msg.duration, leaders: msg.leaders || null };
      break;
    case "battle_action":
      gs.battle = { ...(gs.battle || {}), last_action: msg };
      break;
    case "battle_round_end":
      gs.battle = { ...(gs.battle || {}), active: false, remaining: 0, last_winners: msg };
      break;
    case "battle_ranking":
      gs.battle_ranking = msg;
      break;
    case "caca_state": {
      const cacaConfig = db.getCacaConfig(tenant.id);
      tenant.cacaState = { ...msg, show_ranking: cacaConfig.show_ranking, display: cacaConfig.display };
      break;
    }
    case "vpet_state":
      tenant.vpetState = msg;
      break;
    case "vpet_status":
      if (tenant.vpetState) {
        tenant.vpetState.hunger = msg.hunger !== undefined ? msg.hunger : tenant.vpetState.hunger;
        tenant.vpetState.energy = msg.energy !== undefined ? msg.energy : tenant.vpetState.energy;
        tenant.vpetState.phase = msg.phase || tenant.vpetState.phase;
        tenant.vpetState.level = msg.level !== undefined ? msg.level : tenant.vpetState.level;
      }
      break;
    case "vpet_bag":
      if (!tenant.vpetState) tenant.vpetState = {};
      tenant.vpetState.batalhas_disponiveis = msg.batalhas_disponiveis !== undefined ? msg.batalhas_disponiveis : 0;
      tenant.vpetState.bag_max = msg.max !== undefined ? msg.max : 3;
      break;
    case "vpet_battle_start":
      if (!tenant.vpetState) tenant.vpetState = {};
      tenant.vpetState.battle = {
        state: msg.state || "countdown",
        boss_name: msg.boss_name || "BOSS",
        boss_hp: msg.boss_hp || 0,
        boss_max_hp: msg.boss_max_hp || 1,
        timer: msg.timer || 0,
        next_in: msg.next_in || 900,
        color: msg.color || "",
      };
      break;
    case "vpet_battle_tick":
      if (!tenant.vpetState) tenant.vpetState = {};
      if (!tenant.vpetState.battle || tenant.vpetState.battle.state === "idle") {
        tenant.vpetState.battle = { state: "fight", boss_name: "BOSS", boss_hp: msg.hp || 0, boss_max_hp: msg.max || 1, timer: msg.timer || 0, next_in: 900 };
      } else {
        tenant.vpetState.battle.boss_hp = msg.hp !== undefined ? msg.hp : tenant.vpetState.battle.boss_hp;
        tenant.vpetState.battle.boss_max_hp = msg.max || tenant.vpetState.battle.boss_max_hp;
        tenant.vpetState.battle.timer = msg.timer !== undefined ? msg.timer : tenant.vpetState.battle.timer;
      }
      break;
    case "vpet_battle_fight":
      if (tenant.vpetState && tenant.vpetState.battle) {
        tenant.vpetState.battle.state = "fight";
        tenant.vpetState.battle.timer = msg.timer !== undefined ? msg.timer : tenant.vpetState.battle.timer;
      }
      break;
    case "vpet_battle_end":
      if (tenant.vpetState && msg.state) {
        tenant.vpetState = msg.state;
      } else if (tenant.vpetState) {
        tenant.vpetState.battle = { state: "idle", boss_name: "", boss_hp: 0, boss_max_hp: 0, timer: 0, next_in: 900 };
      }
      break;
    case "tres_state":
      tenant.tresState = msg;
      break;
    case "tres_winner":
    case "tres_timeout":
    case "tres_reveal_size":
    case "tres_reveal_letter":
    case "tres_dica":
    case "tres_tick":
    case "tres_wrong_guess":
      if (tenant.tresState) tenant.tresState = { ...tenant.tresState, ...msg };
      break;
    case "caca_word_found":
      // o estado completo chega junto via caca_state
      break;
  }
}

function logPalavraDebug(tenant, event, details = {}) {
  if (!tenant) return;
  // Campos explicitamente montados pelos call sites; não incluir palavra secreta,
  // texto completo de charada ou comentário bruto.
  const { game_id, trace_id, code, duration_ms, ...safeDetails } = details || {};
  broadcastLog(tenant, {
    text: `[debug][Palavra] ${event}`,
    category: "diagnostic",
    game: "palavra",
    level: "debug",
    event: `palavra.${String(event || "unknown").replace(/[^a-zA-Z0-9_.-]/g, "_")}`,
    source: "node",
    session_id: tenant.activeDaemonSessionId || null,
    trace_id: trace_id || null,
    game_id: game_id || null,
    code: code || null,
    duration_ms: duration_ms == null ? null : duration_ms,
    details: safeDetails,
  });
}

function logStructuredEvent(tenant, { category, level, event, message, game, game_id, trace_id, code, duration_ms, details } = {}) {
  if (!tenant) return;
  broadcastLog(tenant, {
    text: String(message || event || "Evento do sistema"),
    category,
    level,
    event,
    source: "node",
    game,
    game_id,
    session_id: tenant.activeDaemonSessionId || null,
    trace_id: trace_id || null,
    code: code || null,
    duration_ms: duration_ms == null ? null : duration_ms,
    details: details || null,
  });
}

function broadcastStatus(tenant, status, { daemonUnavailable = false } = {}) {
  tenant.currentStatus = status;
  broadcastToClients(tenant.logClients, { type: "status", ...status });
  if (status.state === "connected") {
    broadcastToClients(tenant.browserClients, { type: "python_connected" });
  } else if (status.state === "offline" || status.state === "disconnected") {
    // Não limpa currentWord: mantém a palavra da rodada em andamento mesmo com queda
    broadcastToClients(tenant.browserClients, { type: "python_disconnected" });
    if (tenant.cordaState?.active) {
      if (!daemonUnavailable) daemonSend({ cmd: "corda_stop", tenant_id: tenant.id });
      tenant.cordaState = { ...tenant.cordaState, active: false, round_active: false, pending_force: 0 };
      broadcastToClients(tenant.browserClients, tenant.cordaState);
    }
    // Auto-pause: se o V-Pet está ativo, pausa para não zerar fome/energia offline
    const vs = tenant.vpetState;
    if (vs && vs.active) {
      if (!daemonUnavailable) daemonSend({ cmd: "vpet_stop", tenant_id: tenant.id });
      vs.active = false;
      broadcastToClients(tenant.browserClients, { type: "vpet_state", ...vs });
      broadcastLog(tenant, {
        text: "[Bichinho] Live desconectada — mascote pausado automaticamente",
        category: "game", level: "info", game: "vpet", event: "vpet.auto_paused_on_disconnect", source: "node",
      });
    }
  }
}

function broadcastStatusAll(status) {
  for (const tenant of tenants.values()) {
    broadcastStatus(tenant, status);
  }
}

// ---------------- Daemon (Python service) ----------------

const Daemon = require("./lib/daemon");

const DAEMON_ENV = {
  ...process.env,
  PYTHONIOENCODING: "utf-8",
  PYTHONUNBUFFERED: "1",
  OPENROUTER_API_KEY: integrationSecrets.read("openrouter").secret,
  STARSG_API_KEY: integrationSecrets.read("starsg").secret,
  SIGN_API_KEY: integrationSecrets.read("eulerstream_signing").secret,
};

let daemon = null;

function resetAllTenantSessions() {
  for (const tenant of tenants.values()) {
    tenant.sessionStarted = false;
    tenant.activeDaemonSessionId = null;
    tenant.activeLiveUsername = null;
    tenant.activeLiveEngine = null;
    tenant.autoResumeSessionId = null;
    tenant.autoResumeExpectedRoomId = null;
  }
}

function onDaemonDown() {
  const resumable = new Set(db.listActiveLiveConnections());
  for (const id of resumable) getTenant(id);
  resetAllTenantSessions();
  for (const tenant of tenants.values()) {
    if (resumable.has(Number(tenant.id))) {
      const user = db.getUserById(tenant.id);
      tenant.currentStatus = { state: "reconnecting", user: user?.tiktok_username || "",
        room_id: tenant.currentRoomId || "" };
      broadcastToClients(tenant.logClients, { type: "status", ...tenant.currentStatus });
      logAutoResumeWaiting(tenant, user);
    } else {
      broadcastStatus(tenant, { state: "offline" }, { daemonUnavailable: true });
    }
  }
}

function resumePersistedLiveConnections(reason = "daemon_ready") {
  for (const id of db.listActiveLiveConnections()) {
    const user = db.getUserById(id);
    const tenant = getTenant(id);
    if (!user || user.status !== "active" || !featureAllowed(user, "connect")) {
      db.clearActiveLiveConnection(id);
      logStructuredEvent(tenant, { category: "connection", level: "warning",
        event: "connection.auto_resume.rejected", code: "ACCOUNT_NOT_ELIGIBLE",
        message: "Reconexão automática cancelada porque a conta não está ativa ou não tem acesso à conexão." });
      broadcastStatus(tenant, { state: "offline" }, { daemonUnavailable: true });
      continue;
    }
    if (tenant.sessionStarted && tenant.activeDaemonSessionId) continue;
    const result = startTenantLive(user, { automatic: true, reason });
    if (!result.success && result.permanent) {
      db.clearActiveLiveConnection(id);
      broadcastStatus(tenant, { state: "offline" }, { daemonUnavailable: true });
    }
  }
}

function routeDaemonStderr(line) {
  try { metrics.recordProcessError(); } catch {}
  const tenantId = msgTenant(line);
  if (tenantId && tenants.has(tenantId)) {
    broadcastLog(getTenant(tenantId), {
      text: `[stderr] ${logstore.sanitizeText(line)}`,
      category: "error", level: "error", event: "daemon.stderr.received", source: "python",
      code: "DAEMON_STDERR",
    });
  } else {
    processLog({ category: "error", level: "error", event: "daemon.stderr.unscoped",
      message: logstore.sanitizeText(line), code: "DAEMON_STDERR", source: "python" });
  }
}

function startDaemon() {
  daemon = new Daemon({
    pythonBin: PYTHON_BIN,
    servicePath: SERVICE_PATH,
    env: DAEMON_ENV,
    onMessage: handleDaemonMessage,
    onStderr: routeDaemonStderr,
    onDown: onDaemonDown,
  });
  daemon.start();
}

function daemonSend(obj) {
  if (!daemon) startDaemon();
  return daemon ? daemon.send(obj) : false;
}

// Estado do daemon Python para o Monitor de Servidor (nao muda contrato de jogos).
function getDaemonStatus() {
  return {
    alive: !!(daemon && daemon.proc),
    pid: daemon ? daemon.pid : null,
    backoff: daemon ? daemon.backoff : 0,
  };
}

// Servico externo de TTS (Kokoro) e opcional; sem URL => "nao configurado".
const TTS_CONFIGURED = !!process.env.KOKORO_URL;
const staleSessionWarnAt = new Map();
const giftGallerySummaryAt = new Map();
const giftGalleryRejectAt = new Map();
const levelDiagnosticWindows = new Map();
const autoResumeLogWindows = new Map();

function logAutoResumeWaiting(tenant, user) {
  const now = Date.now();
  const previous = autoResumeLogWindows.get(tenant.id);
  if (previous && now - previous.at < 30000) {
    previous.suppressed_count++;
    return;
  }
  autoResumeLogWindows.set(tenant.id, { at: now, suppressed_count: 0 });
  logStructuredEvent(tenant, { category: "connection", level: "warning",
    event: "connection.auto_resume.waiting", code: "DAEMON_RESTARTED",
    message: "Serviço reiniciando; reconectando à live automaticamente.",
    details: { engine: user?.tiktok_engine || "tiktoklive", suppressed_count: previous?.suppressed_count || 0 } });
}

function logLevelObservationSummary(tenant, observation, levelUpCount) {
  if (!/^(1|true|yes)$/i.test(String(process.env.TIKTOK_LEVEL_DIAGNOSTICS || ""))) return;
  const now = Date.now();
  const current = levelDiagnosticWindows.get(tenant.id) || { started_at: now, observations: 0, level_up_count: 0, room_id: "" };
  current.observations++;
  current.level_up_count += Number(levelUpCount) || 0;
  current.room_id = String(observation.room_id || current.room_id || "");
  if (now - current.started_at >= 10000) {
    logStructuredEvent(tenant, {
      category: "diagnostic", level: "debug", event: "community.level.observation_summary",
      message: "Resumo técnico de níveis observados na live.",
      details: { observation_count: current.observations, level_up_count: current.level_up_count,
        room_id: current.room_id, window_ms: now - current.started_at },
    });
    levelDiagnosticWindows.set(tenant.id, { started_at: now, observations: 0, level_up_count: 0, room_id: current.room_id });
  } else {
    levelDiagnosticWindows.set(tenant.id, current);
  }
}

function warnStaleSessionMessage(tenant, msg) {
  if (msg.type !== "status" && msg.type !== "game") return;
  const key = `${tenant.id}:${msg.session_id || "missing"}:${msg.type}:${(msg.status && msg.status.state) || (msg.msg && msg.msg.type) || "?"}`;
  const now = Date.now();
  if (now - (staleSessionWarnAt.get(key) || 0) < 30000) return;
  staleSessionWarnAt.set(key, now);
  logStructuredEvent(tenant, {
    category: "diagnostic", level: "warning", event: "daemon.session.stale_message",
    message: "Mensagem atrasada do daemon ignorada.", trace_id: msg.trace_id,
    details: { message_type: msg.type, received_session_id: msg.session_id || null,
      active_session_id: tenant.activeDaemonSessionId || null },
  });
}

function handleDaemonMessage(msg) {
  // Respostas do motor público (site) não têm tenant_id e são resolvidas por req_id.
  if (contextoPublic.handleDaemonMessage(msg)) return;
  if (msg.type === "daemon_ready") {
    processLog({ category: "connection", level: "info", event: "daemon.ready",
      message: "Daemon pronto para receber comandos.", source: "python" });
    resumePersistedLiveConnections("daemon_ready");
    return;
  }
  const tenantId = msg.tenant_id;
  if (tenantId !== null && tenantId !== undefined) {
    const tenant = getTenant(tenantId);
    if (!sessionGuard.shouldAcceptDaemonMessage(tenant, msg)) {
      warnStaleSessionMessage(tenant, msg);
      return;
    }
    if (msg.type === "status") {
      const status = msg.status || {};
      const expectedRoomId = tenant.autoResumeExpectedRoomId;
      if (status.room_id) tenant.currentRoomId = String(status.room_id);
      if (status.state === "connected" && tenant.autoResumeSessionId === msg.session_id) {
        logStructuredEvent(tenant, { category: "connection", level: "info",
          event: "connection.auto_resume.completed", code: "LIVE_RECONNECTED",
          trace_id: msg.trace_id, message: "Conexão com a live retomada automaticamente.",
          details: { engine: tenant.activeLiveEngine || "tiktoklive",
            same_room: expectedRoomId ? String(status.room_id || "") === String(expectedRoomId) : null } });
        tenant.autoResumeSessionId = null;
        tenant.autoResumeExpectedRoomId = null;
      }
      if (status.state === "offline" && msg.session_id === tenant.activeDaemonSessionId) {
        if (tenant.autoResumeSessionId === msg.session_id) {
          logStructuredEvent(tenant, { category: "connection", level: "warning",
            event: "connection.auto_resume.failed", code: "LIVE_UNAVAILABLE",
            trace_id: msg.trace_id, message: "Não foi possível retomar a conexão porque a live não está disponível.",
            details: { engine: tenant.activeLiveEngine || "tiktoklive" } });
          tenant.autoResumeSessionId = null;
          tenant.autoResumeExpectedRoomId = null;
        }
        tenant.sessionStarted = false;
        tenant.activeDaemonSessionId = null;
        tenant.activeLiveUsername = null;
        tenant.activeLiveEngine = null;
        db.clearActiveLiveConnection(tenant.id);
      }
      broadcastStatus(tenant, status);
    } else if (msg.type === "interaction") {
      // Ingestão em lote (relatórios). Não é difundido aos clientes.
      const interaction = msg.interaction || {};
      interactions.ingest(tenant, interaction);
      quizLiveEngine.handleInteraction(tenant, interaction);
    } else if (msg.type === "live_session") {
      // Reutiliza o ranking em reconexões transitórias; o conector sinaliza
      // explicitamente quando a mesma sala iniciou uma nova transmissão.
      const p = msg.live_session || {};
      if (p.state === "start") {
        const previousLikesRoomId = String(tenant.likesRoomId || "");
        const entriesBefore = tenant.likesByUser instanceof Map ? tenant.likesByUser.size : 0;
        const restoredState = tenant.likesStateRestored === true;
        if (p.room_id) tenant.currentRoomId = String(p.room_id);
        const galleryReset = giftGallery.onLiveSessionStart(tenant, p.room_id, p.new_live === true);
        if (galleryReset) {
          const galleryStateMessage = { type: "gift_gallery_state", state: galleryReset.state };
          broadcastOverlayEvent(tenant, galleryStateMessage);
          broadcastToClients(tenant.browserClients, galleryStateMessage);
          logStructuredEvent(tenant, { category: "game", level: "info",
            event: "gift_gallery.live.reset", code: "GIFT_GALLERY_LIVE_RESET",
            message: "Galeria limpa para a nova transmissão.",
            details: { cause: galleryReset.cause, previous_room_id: galleryReset.previous_room_id,
              room_id: galleryReset.state.room_id } });
        }
        const treeReset = diamondTree.onLiveSessionStart(tenant, p);
        if (treeReset.reset) {
          logStructuredEvent(tenant, {
            category: "game", level: "info", event: "diamond_tree.live.reset",
            code: "DIAMOND_TREE_LIVE_RESET", message: "Árvore dos Presentes iniciada para a live.",
            details: { room_id: String(p.room_id || ""), cause: p.new_live === true ? "new_live" : "room_changed" },
          });
          const treeSettings = db.getDiamondTreeSettings(tenant.id);
          broadcastOverlayEvent(tenant, {
            type: "diamond_tree_reset",
            diamonds_per_light: treeSettings.diamonds_per_light,
            sleigh_min_diamonds: treeSettings.sleigh_min_diamonds,
          });
        }
        interactions.openSession(tenant, p);
        const rankingReset = liveLikesState.ensureRoomState(tenant, p.room_id, p.new_live === true);
        if (rankingReset) {
          tenant.gameState.likes_ranking = [];
          tenant.gameState.likes_ranking_all = [];
          broadcastOverlayEvent(tenant, { type: "likes_ranking", ranking: [], ranking_all: [] });
          logStructuredEvent(tenant, { category: "game", level: "info", event: "likes.ranking.reset",
            code: "LIVE_LIKES_RANKING_RESET", message: "Ranking de curtidas reiniciado para a nova transmissão.",
            details: { room_id: String(p.room_id || ""), previous_room_id: previousLikesRoomId,
              cause: p.new_live === true ? "same_room_restart"
                : restoredState && previousLikesRoomId && previousLikesRoomId !== String(p.room_id || "")
                  ? "restore_mismatch" : "new_room",
              entries_before: entriesBefore, entries_after: 0 } });
        }
        scheduleLiveLikesStatePersistence(tenant);
      }
    } else if (msg.type === "viewer_level") {
      // Sincroniza nível do usuário e, se subiu DURANTE a live, difunde level_up.
      const observation = msg.viewer_level || {};
      const res = levels.handleViewerLevel(tenant, observation);
      logLevelObservationSummary(tenant, observation, res.events.length);
      for (const ev of res.events) {
        const payload = { type: "level_up", ...ev };
        broadcastToClients(tenant.browserClients, payload);
        broadcastToClients(tenant.logClients, payload);
        logStructuredEvent(tenant, {
          category: "notice", level: "info", event: "community.level.upgraded",
          message: `Nível de ${ev.axis} atualizado.`,
          details: { axis: ev.axis, before: ev.before, after: ev.after, user: ev.user },
        });
      }
    } else if (msg.type === "game") {
      let gameMsg = msg.msg || {};
      if (gameMsg.type === "live_league_update") {
        const activeRoom = tenant.sessionStarted ? String(tenant.currentRoomId || "") : "";
        const receivedRoom = String(gameMsg.room_id || "");
        if (!activeRoom || receivedRoom !== activeRoom || !Array.isArray(gameMsg.updates)) return;
        let state = null;
        for (const update of gameMsg.updates.slice(0, 8)) {
          state = db.saveLiveLeagueOverlayState(tenant.id, activeRoom, update);
          if (state) break;
        }
        if (!state) return;
        const stateMessage = { type: "live_league_state", state };
        broadcastOverlayEvent(tenant, stateMessage);
        broadcastToClients(tenant.browserClients, stateMessage);
        const now = Date.now();
        if (now - (liveLeagueUpdateLogAt.get(tenant.id) || 0) >= 30000) {
          liveLeagueUpdateLogAt.set(tenant.id, now);
          logStructuredEvent(tenant, {
            category: "game", level: "info", event: "live_league.state.updated",
            code: "LIVE_LEAGUE_STATE_UPDATED", trace_id: gameMsg.trace_id,
            message: "Dados da Liga LIVE recebidos do TikTokLive.",
            details: { source: state.source, league: state.league, class_type: state.class_type,
              star_count: state.star_count, own_rank: state.own_rank,
              current_score: state.current_score },
          });
        }
        return;
      }
      if (gameMsg.type === "game_recovery_checkpoint") {
        const checkpoint = gameMsg.checkpoint;
        if (checkpoint && checkpoint.version === 1 && checkpoint.game_id === tenant.gameState.game_id &&
            tenant.gameState.active && !tenant.gameState.finished) {
          tenant.gameRecoveryCheckpoint = {
            ...checkpoint,
            current_riddle: tenant.gameState.current_riddle || checkpoint.current_riddle || null,
          };
          db.saveActiveGameRecovery(tenant.id, tenant.gameRecoveryCheckpoint);
        }
        return;
      }
      if (gameMsg.type === "game_recovery_cleared") {
        tenant.gameRecoveryCheckpoint = null;
        db.clearActiveGameRecovery(tenant.id);
        if (gameMsg.reason === "room_mismatch" && tenant.gameState.active && !tenant.gameState.finished) {
          tenant.gameState.active = false;
          tenant.gameState.current_riddle = null;
        }
        return;
      }
      if (gameMsg.type === "likes_ranking_delta") {
        const previousRoomId = tenant.currentRoomId;
        const previousLikesRoomId = String(tenant.likesRoomId || "");
        const entriesBefore = tenant.likesByUser instanceof Map ? tenant.likesByUser.size : 0;
        const restoredState = tenant.likesStateRestored === true;
        const changed = liveLikesState.applyLikeDelta(tenant, gameMsg);
        const rankingRoomChanged = previousLikesRoomId !== String(tenant.likesRoomId || "");
        if (rankingRoomChanged) {
          tenant.gameState.likes_ranking = [];
          tenant.gameState.likes_ranking_all = [];
          logStructuredEvent(tenant, { category: "game", level: "info", event: "likes.ranking.reset",
            code: "LIVE_LIKES_RANKING_RESET", message: "Ranking de curtidas reiniciado após detectar outra transmissão.",
            details: { room_id: String(tenant.likesRoomId || ""), previous_room_id: previousLikesRoomId,
              cause: restoredState ? "restore_mismatch" : "new_room",
              entries_before: entriesBefore, entries_after: tenant.likesByUser.size } });
        }
        if (changed) {
          tenant.gameState.likes_ranking = liveLikesState.ranking(tenant, 5);
          tenant.gameState.likes_ranking_all = liveLikesState.ranking(tenant, 10);
        }
        if (changed || rankingRoomChanged) broadcastOverlayEvent(tenant, {
          type: "likes_ranking", ranking: tenant.gameState.likes_ranking,
          ranking_all: tenant.gameState.likes_ranking_all,
        });
        if (changed || rankingRoomChanged || tenant.currentRoomId !== previousRoomId)
          scheduleLiveLikesStatePersistence(tenant);
        return;
      }
      if (gameMsg.type === "likes_activity") {
        // Atividade da fonte de likes é efêmera: entrega apenas aos overlays
        // autenticados do tenant, sem alterar estado/ranking ou inundar os logs.
        liveLikesState.applyLikeActivity(tenant, gameMsg);
        broadcastToClients(tenant.browserClients, gameMsg);
        broadcastOverlayEvent(tenant, { type: "likes_christmas_activity", activity: gameMsg });
        return;
      }
      if (gameMsg.type === "riddle_audio") {
        // A narração da charada toca apenas no painel streamer, nunca na página pública/OBS.
        broadcastToClients(tenant.logClients, gameMsg);
        return;
      }
      if (gameMsg.type === "action_alert_event") {
        // Alertas de follow/share/entrada são consumidos pelo painel autenticado;
        // não precisam atualizar estado de jogo nem ser enviados às fontes públicas.
        gameMsg = actionAlerts.enrichGifterJoinAlert(db, tenant, gameMsg);
        broadcastToClients(tenant.logClients, gameMsg);
        return;
      }
      if (gameMsg.type === "corda_state") {
        if(!tenant.cordaLayout) tenant.cordaLayout=corda.layout(db.getCordaConfig(tenantId));
        gameMsg.config={...gameMsg.config,...tenant.cordaLayout};
        tenant.cordaState = gameMsg;
      }
      if (gameMsg.type === "duelo_state") {
        tenant.dueloState = gameMsg;
      }
      if (gameMsg.type === "gift_gallery_update") {
        const result = giftGallery.applyUpdate(tenant, gameMsg);
        if (!result.accepted) {
          const now = Date.now();
          const prior = giftGalleryRejectAt.get(tenant.id);
          if (prior && now - prior.at < 30000) prior.suppressed_count += 1;
          else {
            logStructuredEvent(tenant, { category: "diagnostic", level: "warning",
              event: "gift_gallery.update.rejected", code: "GIFT_GALLERY_UPDATE_REJECTED",
              trace_id: result.trace_id || gameMsg.trace_id,
              message: "Uma atualização da galeria não correspondeu à sessão ativa.",
              details: { reason: result.reason || "unknown", received_room_id: String(gameMsg.room_id || "").slice(0, 128),
                active_room_id: String(tenant.currentRoomId || "").slice(0, 128),
                gift_count: Array.isArray(gameMsg.gifts) ? gameMsg.gifts.length : 0,
                suppressed_count: prior?.suppressed_count || 0 } });
            giftGalleryRejectAt.set(tenant.id, { at: now, suppressed_count: 0 });
          }
          return;
        }
        if (result.changed) {
          const stateMessage = { type: "gift_gallery_state", state: result.state, trace_id: result.trace_id };
          broadcastOverlayEvent(tenant, stateMessage);
          broadcastToClients(tenant.browserClients, stateMessage);
          const now = Date.now();
          const last = giftGallerySummaryAt.get(tenant.id) || 0;
          if (now - last >= 30000) {
            giftGallerySummaryAt.set(tenant.id, now);
            logStructuredEvent(tenant, { category: "game", level: "info",
              event: "gift_gallery.state.updated", trace_id: result.trace_id,
              message: "Progresso da Galeria de Presentes atualizado.",
              details: { room_id: result.state.room_id, cycle_id: result.state.cycle_id,
                total: result.state.total, illuminated: result.state.illuminated,
                remaining: result.state.remaining } });
          }
        }
        for (const transition of result.transitions) {
          broadcastOverlayEvent(tenant, transition);
          broadcastToClients(tenant.browserClients, transition);
          if (transition.completed) logStructuredEvent(tenant, { category: "game", level: "info",
            event: "gift_gallery.completed", trace_id: result.trace_id,
            message: "A galeria oficial de presentes foi concluída.",
            details: { room_id: transition.room_id, cycle_id: transition.cycle_id,
              total: transition.total } });
        }
        return;
      }
      if (gameMsg.type === "gift_image_cached") {
        const imageUpdate = diamondTree.applyCapturedGiftImage(tenant, gameMsg, GIFT_IMAGES_DIR);
        if (imageUpdate) broadcastOverlayEvent(tenant, imageUpdate);
        return;
      }
      if (gameMsg.type === "gift_event") {
        const roomId = String(gameMsg.room_id || tenant.currentRoomId || "");
        const image = diamondTreeGiftImage(gameMsg.gift_id, gameMsg.gift || gameMsg.gift_name);
        gameMsg = { ...gameMsg, room_id: roomId, image };
        diamondTree.applyGift(tenant, gameMsg, image);
        broadcastOverlayEvent(tenant, gameMsg);
      }
      if (gameMsg.type === "likes_ranking" && tenant.currentRoomId) {
        // Snapshots do daemon atualizam os demais metadados, mas não substituem
        // o acumulado da sala após uma reinicialização do processo Python.
        gameMsg = { ...gameMsg,
          ranking: liveLikesState.ranking(tenant, 5),
          ranking_all: liveLikesState.ranking(tenant, 10) };
      }
      updateGameState(tenant, gameMsg);
      broadcastToClients(tenant.browserClients, gameMsg);
      broadcastToClients(tenant.logClients, gameMsg);
    } else if (msg.type === "log") {
      broadcastLog(tenant, {
        text: msg.text || "",
        category: msg.category,
        game: msg.game || "",
        level: msg.level || "",
        event: msg.event,
        source: msg.source || "python",
        session_id: msg.session_id || tenant.activeDaemonSessionId || null,
        trace_id: msg.trace_id,
        game_id: msg.game_id,
        code: msg.code,
        duration_ms: msg.duration_ms,
        details: msg.details,
      });
    } else if (msg.type === "panel_word") {
      tenant.currentWord = msg.text || "";
      broadcastToClients(tenant.logClients, { type: "word", word: tenant.currentWord });
    } else if (msg.type === "tts_test_ready") {
      broadcastToClients(tenant.logClients, { type: "tts_test_ready", url: msg.text || "" });
    } else if (msg.type === "quiz_narration_ready") {
      const narration=msg.text||{};
      quizLiveEngine.narrationReady(tenant.id,narration.match_id,narration.question_no,narration.url,narration.trace_id,narration.duration_ms);
    } else if (msg.type === "quiz_narration_failed") {
      const narration=msg.text||{};
      quizLiveEngine.narrationFailed(tenant.id,narration.match_id,narration.question_no,narration.trace_id,5000,narration.code);
    } else if (msg.type === "narrate") {
      const payload = msg.text || {};
      broadcastToClients(tenant.logClients, {
        type: "chat_narrate",
        text: typeof payload === "object" ? payload.text || "" : payload,
        url: (typeof payload === "object" && payload.url) || "",
        reset: typeof payload === "object" && payload.reset === true,
        enabled: typeof payload === "object" && typeof payload.enabled === "boolean" ? payload.enabled : undefined,
        expires_in_ms: typeof payload === "object" ? Number(payload.expires_in_ms) || 0 : 0,
      });
    } else if (msg.type === "gifts_synced") {
      broadcastToClients(tenant.logClients, { type: "gifts_synced", result: msg.text || {} });
    }
    return;
  }
  if (msg.type === "log") {
    processLog({ category: "connection", level: "info", event: "daemon.global_log",
      message: logstore.sanitizeText(msg.text || ""), source: "python" });
  }
}

function msgTenant(line) {
  try {
    const parsed = JSON.parse(line);
    return parsed.tenant_id;
  } catch {
    return null;
  }
}

function killDaemon() {
  // Os presentes do ranking de diamantes entram em lote para reduzir escrita
  // no SQLite. Descarrega o lote pendente antes de encerrar o processo.
  try { interactions.flush(); } catch (error) {
    console.error("[interactions] shutdown flush failed:", error && error.name || "Error");
  }
  // Em encerramento gracioso do Node, mantém a intenção de conexão para que
  // a próxima instância retome as lives sem depender de um clique no painel.
  for (const tenant of tenants.values()) {
    persistLiveLikesState(tenant);
    if (tenant.sessionStarted && tenant.activeDaemonSessionId) db.saveActiveLiveConnection(tenant.id);
  }
  if (daemon) daemon.kill();
  daemon = null;
}
process.on("exit", killDaemon);
installShutdownSignalLogging({
  processLog,
  shutdown: killDaemon,
  getRuntimeDetails: () => ({
    daemon_pid: daemon && daemon.pid,
    active_live_sessions: [...tenants.values()].filter(tenant => tenant.sessionStarted).length,
  }),
});
startDaemon();

// ---------------- Monitor de Servidor: amostragem + motor de incidentes ----------------
// Amostra host (CPU/RAM/disco) a cada minuto e roda o motor de transicoes de
// incidentes a cada 20s. Ambos com unref para nao segurar o processo.
metrics.sampleHost().catch(() => {});
const hostSampler = setInterval(() => { metrics.sampleHost().catch(() => {}); }, 60000);
if (hostSampler.unref) hostSampler.unref();

const monitorEngine = monitor.createEngine({
  db,
  metrics,
  sse: monitorSse,
  tenants,
  getDaemonStatus,
  ttsConfigured: TTS_CONFIGURED,
});
const monitorTicker = setInterval(() => { monitorEngine.tick(); }, monitor.ENGINE_INTERVAL_MS);
if (monitorTicker.unref) monitorTicker.unref();

// ---------------- Config helpers ----------------

function readGiftTags() {
  try {
    if (db.getGifts({ onlyActive: false }).length) return db.getGiftTagsDerived();
  } catch {}
  try {
    return JSON.parse(fs.readFileSync(GIFT_TAGS_PATH, "utf-8"));
  } catch {
    return [];
  }
}

function readGiftImageMap() {
  let map = {};
  try {
    map = JSON.parse(fs.readFileSync(GIFT_IMAGE_MAP_PATH, "utf-8")) || {};
  } catch {}
  try {
    // O catálogo do SQLite prevalece; o mapa versionado mantém ícones de
    // presentes legados que ainda não receberam icon_local na sincronização.
    return { ...map, ...db.getGiftImageMapDerived() };
  } catch { return map; }
}

let diamondTreeImageMapCache = { loaded_at: 0, map: {}, names: new Map() };
function normalizeDiamondTreeGiftName(value) {
  return String(value || "").trim().normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLocaleLowerCase("pt-BR");
}

function diamondTreeGiftImage(giftId, giftName) {
  if (Date.now() - diamondTreeImageMapCache.loaded_at > 60000) {
    const map = readGiftImageMap();
    const names = new Map(Object.entries(map).map(([key, value]) => [normalizeDiamondTreeGiftName(key), value]));
    diamondTreeImageMapCache = { loaded_at: Date.now(), map, names };
  }
  let mapped = diamondTreeImageMapCache.map[String(giftId || "")]
    || diamondTreeImageMapCache.map[String(giftName || "")]
    || diamondTreeImageMapCache.names.get(normalizeDiamondTreeGiftName(giftName));
  if (!mapped) {
    try {
      mapped = db.getGiftById(giftId)?.icon_local || db.getGiftByName(giftName)?.icon_local || "";
    } catch {}
  }
  const filename = path.basename(String(mapped || ""));
  return /^[a-zA-Z0-9_.-]{1,120}$/.test(filename) && filename !== "." && filename !== ".."
    ? `/gift-images/${filename}` : "";
}

function readTenantGiftConfig(tenantId) {
  return db.getTenantGiftConfig(tenantId);
}

const DEFAULT_SETTINGS = db.DEFAULT_SETTINGS;

function readTenantSettings(tenantId) {
  return db.getTenantSettings(tenantId);
}

// ---------------- Auth / Admin / Panel (rotas - Fase B-2b) ----------------
require("./routes/auth")(app, { db, auth, getTenant, PYTHON_BIN, activityForUser });

// ---------------- Relatórios do streamer (por live/room_id) ----------------
require("./lib/reports")(app, { db, auth });

// ---------------- Shared/public configs ----------------

// ---------------- Gifts / gift-config / Alertas sonoros (rotas - Fase B-2b) ----------------
require("./routes/gifts")(app, { db, path, fs, multer, auth, getTenant, daemonSend, broadcastToClients, readGiftTags, readGiftImageMap, readTenantGiftConfig });

// ---------------- Jogo Contexto publico (site) ----------------
contextoPublic.register(app, { daemonSend });

// ---------------- Ajuda e Suporte (rotas) ----------------
// Chamados, sugestões, respostas rápidas e Central de Ajuda. Anexos ficam em
// node/data/support-files (fora de public/) e são servidos por endpoint autenticado.
require("./routes/support")(app, { db, auth, multer, fs, path });

// ---------------- Monitor de Servidor (rotas) ----------------
// REST (snapshot/series/widget/incidents/silences) + SSE de eventos importantes.
require("./routes/monitor")(app, {
  db, auth, metrics, monitor, sse: monitorSse, getDaemonStatus, tenants, ttsConfigured: TTS_CONFIGURED,
});
require("./routes/admin-dashboard")(app, { db, auth, log: processLog });
require("./routes/admin-sound-library")(app, { db, auth, fs, path, multer, log: processLog });

// ---------------- Planos e Assinaturas (Mercado Pago) ----------------

const MP_API = "https://api.mercadopago.com";
const mpAccessToken = () => integrationSecrets.read("mercadopago").secret;
const mpWebhookSecret = () => integrationSecrets.read("mercadopago_webhook").secret;

async function mpFetch(path, opts = {}) {
  const accessToken = mpAccessToken();
  if (!accessToken) return { status: 503, data: { error: "MERCADOPAGO_NOT_CONFIGURED" } };
  const res = await fetch(MP_API + path, {
    ...opts,
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${accessToken}`,
      ...(opts.headers || {}),
    },
  });
  const text = await res.text();
  try { return { status: res.status, data: JSON.parse(text) }; } catch { return { status: res.status, data: text }; }
}

const ttsCreditRoutes = require("./routes/tts-credits")(app, { db, auth, mpFetch,
  mpConfigured: () => Boolean(mpAccessToken()), getPublicBaseUrl: () => checkoutConfig.read().publicBaseUrl,
  getPublicKey: () => integrationSecrets.read("mercadopago_public_key").secret, log: processLog });
require("./routes/admin-finance")(app, { db, auth, mpFetch, mpConfigured: () => Boolean(mpAccessToken()), log: processLog });

require("./routes/admin-integrations")(app, { auth, integrationSecrets, providerConfig: require("./lib/elevenlabs-config"), checkoutConfig,
  getDaemonOpenRouterKey: () => DAEMON_ENV.OPENROUTER_API_KEY,
  getDaemonStarsgKey: () => DAEMON_ENV.STARSG_API_KEY,
  getDaemonSigningKey: () => DAEMON_ENV.SIGN_API_KEY,
  setDaemonSigningKey: (apiKey, metadata = {}) => {
    DAEMON_ENV.SIGN_API_KEY = apiKey;
    return daemonSend({ cmd: "tiktok_signing_config", tenant_id: metadata.actor_id,
      trace_id: metadata.trace_id, api_key: apiKey });
  }, log: processLog });

require("./routes/billing")(app, { db, auth, mpFetch, mpAccessToken, mpWebhookSecret, checkoutConfig, ttsCreditRoutes, processLog });

setInterval(() => {
  try {
    const now = new Date().toISOString();
    const rows = db.db.prepare(
      "SELECT id, plan_expires_at, plan FROM users WHERE subscription_status = 'active' AND plan != 'free' AND plan_expires_at IS NOT NULL AND plan_expires_at != '' AND plan_expires_at < ?"
    ).all(now);
    for (const r of rows) {
      db.updateUser(r.id, { subscription_status: "expired", status: "disabled" });
      processLog({ category: "notice", level: "info", event: "billing.account.expired",
        message: "Plano de uma conta expirou.", details: { tenant_id: r.id, plan: r.plan } });
    }
  } catch (e) {}
}, 30 * 60 * 1000);

// ---------------- Layout da sobreposição de ranking de curtidas ----------------
require("./routes/overlays-layout")(app, { db, auth, getTenant, broadcastToClients, broadcastOverlayEvent, logStructuredEvent });
require("./routes/diamond-tree")(app, { db, auth, getTenant, logStructuredEvent, broadcastOverlayEvent });
require("./routes/gift-gallery")(app, { db, auth, getTenant, giftGallery, broadcastOverlayEvent, logStructuredEvent });
require("./routes/live-league-overlay")(app, { db, auth, getTenant, broadcastOverlayEvent, logStructuredEvent });
publicOverlayService = require("./routes/public-overlays")(app, { db, auth, getTenant, diamondTree, liveLikesState, giftGallery });

// ---------------- TTS (voz do servidor) ----------------

require("./routes/elevenlabs")(app, { db, auth, daemonSend, requireFeature,
  log: (id, entry) => logStructuredEvent(getTenant(id), entry),
});

require("./routes/settings-tts")(app, {
  db, auth, getTenant, daemonSend, readTenantSettings, logstore,
});

// ---------------- Game state / history ----------------
require("./routes/palavra")(app, {
  db, auth, tenants, getTenant, featureAllowed, liveOnline, daemonSend,
  broadcastToClients, readTenantGiftConfig, readTenantSettings, logPalavraDebug,
});

// ---------------- Batalha (jogo BATALHA) ----------------
require("./routes/battle")(app, { db, auth, tenants, requireFeature, liveOnline, daemonSend, broadcastToClients });

// ---------------- Caça Palavras ----------------
require("./routes/caca")(app, { db, auth, tenants, getTenant, requireFeature, liveOnline, daemonSend, broadcastToClients });

// ---------------- Jogo dos 3 Pontinhos ----------------
require("./routes/tres")(app, { db, auth, tenants, getTenant, requireFeature, liveOnline, daemonSend, broadcastToClients, logStructuredEvent });

// ---------------- Bichinho Virtual (V-Pet) ----------------
require("./routes/vpet")(app, { db, auth, tenants, requireFeature, liveOnline, daemonSend });

// ---------------- Duelo 1x1 ----------------
corda.register(app, { db, auth, requireFeature, getTenant, daemonSend, liveOnline, broadcastToClients });
const { dueloInitialState, dueloGiftsPayload } = require("./routes/duelo")(app, {
  db, path, fs, multer, PUBLIC_DIR,
  auth, requireFeature, getTenant, daemonSend, liveOnline, broadcastToClients, readGiftTags,
  readGiftImageMap,
});

const { startTenantLive, dueloForceStop } = require("./routes/live-connect")(app, {
  db, auth, requireFeature, getTenant, daemonSend, broadcastStatus,
  broadcastToClients, readTenantSettings, logStructuredEvent, corda, dueloInitialState,
});

// ---------------- WebSocket ----------------

wss.on("connection", (ws, req) => {
  const parsed = new URL(req.url, `http://localhost:${HTTP_PORT}`);
  const pathname = parsed.pathname;
  if (publicOverlayService && publicOverlayService.attachWebSocket(ws, parsed)) return;

  if (pathname === "/logs") {
    const token = parsed.searchParams.get("token");
    let payload;
    try {
      payload = auth.verifyToken(token);
    } catch {
      ws.close(1008, "nao autenticado");
      return;
    }
    const user = db.getUserById(payload.id);
    if (!user || user.status !== "active") {
      ws.close(1008, "conta invalida");
      return;
    }
    const tenant = getTenant(user.id);
    tenant.logClients.push(ws);
    ws.isAlive = true;
    ws.on("pong", () => { ws.isAlive = true; });
    ws.on("close", () => {
      const idx = tenant.logClients.indexOf(ws);
      if (idx !== -1) tenant.logClients.splice(idx, 1);
    });
    ws.send(JSON.stringify({ type: "log", text: "[Painel] Conectado ao servidor de logs" }));
    if (tenant.currentStatus) {
      ws.send(JSON.stringify({ type: "status", ...tenant.currentStatus }));
    }
    if (tenant.currentWord) {
      ws.send(JSON.stringify({ type: "word", word: tenant.currentWord }));
    }
    ws.send(JSON.stringify({ type: "quiz_update", state: quizLiveEngine.stateFor(user.id) }));
    return;
  }

  if (pathname === "/browser") {
    const token = parsed.searchParams.get("token");
    let payload;
    try {
      payload = auth.verifyToken(token);
    } catch {
      ws.close(1008, "nao autenticado");
      return;
    }
    const user = db.getUserById(payload.id);
    if (!user || user.status !== "active") {
      ws.close(1008, "conta invalida");
      return;
    }
    const tenant = getTenant(user.id);
    tenant.browserClients.push(ws);
    ws._tikplayOverlayDiagnostics = {
      connection_id: crypto.randomUUID(),
      connected_at: Date.now(),
      last_pong_at: Date.now(),
      last_event_at: null,
      last_event_type: null,
      outbound_broadcasts: 0,
      heartbeat_timed_out: false,
    };
    logOverlayWsEvent(tenant, ws, { event: "overlay.ws.connected", level: "info", code: "OVERLAY_WS_CONNECTED", message: "Tela do jogo conectada ao servidor." });
    ws.isAlive = true;
    ws.on("pong", () => {
      ws.isAlive = true;
      if (ws._tikplayOverlayDiagnostics) ws._tikplayOverlayDiagnostics.last_pong_at = Date.now();
    });
    ws.on("error", error => {
      logOverlayWsEvent(tenant, ws, { event: "overlay.ws.error", level: "warning", code: "OVERLAY_WS_SOCKET_ERROR", message: "A conexão da tela do jogo apresentou erro.", extraDetails: { error_type: error && error.name || "Error" } });
    });
    ws.on("close", (closeCode, reason) => {
      const idx = tenant.browserClients.indexOf(ws);
      if (idx !== -1) tenant.browserClients.splice(idx, 1);
      const heartbeatTimedOut = !!(ws._tikplayOverlayDiagnostics && ws._tikplayOverlayDiagnostics.heartbeat_timed_out);
      logOverlayWsEvent(tenant, ws, {
        event: heartbeatTimedOut ? "overlay.ws.heartbeat_terminated" : "overlay.ws.disconnected",
        level: heartbeatTimedOut || (closeCode !== 1000 && closeCode !== 1001) ? "warning" : "info",
        code: heartbeatTimedOut ? "OVERLAY_WS_HEARTBEAT_TIMEOUT" : "OVERLAY_WS_CLOSED",
        message: heartbeatTimedOut ? "A tela do jogo deixou de responder ao heartbeat do servidor." : "A tela do jogo desconectou do servidor.",
        closeCode,
        reasonPresent: !!(reason && reason.length),
      });
    });
    const sendBrowserEvent = payload => {
      recordClientDelivery(ws, payload);
      ws.send(JSON.stringify(payload));
    };
    if (tenant.currentStatus && tenant.currentStatus.state === "connected") {
      sendBrowserEvent({ type: "python_connected" });
    }
    if (tenant.cacaState) {
      sendBrowserEvent({ type: "caca_state", ...tenant.cacaState,
        show_ranking: db.getCacaConfig(user.id).show_ranking, display: db.getCacaConfig(user.id).display });
    }
    if (tenant.tresState) {
      sendBrowserEvent({ type: "tres_state", ...tenant.tresState });
    }
    if (tenant.vpetState) {
      sendBrowserEvent({ type: "vpet_state", ...tenant.vpetState });
    }
    sendBrowserEvent(tenant.cordaState || corda.initial(db.getCordaConfig(user.id)));
    const dueloCfg = db.getDueloConfig(user.id);
    if (dueloCfg) {
      sendBrowserEvent({ type: "duelo_state", ...(tenant.dueloState || dueloInitialState(dueloCfg)) });
      sendBrowserEvent({ type: "duelo_gifts", gifts: dueloGiftsPayload(dueloCfg.gifts) });
    }
    return;
  }

  if (pathname === "/quiz-live-browser") {
    const room = String(parsed.searchParams.get("room") || "").trim();
    if (!quizLiveEngine.roomForPublicCode(room)) {
      ws.close(1008, "sala invalida");
      return;
    }
    ws.isAlive = true;
    ws.on("pong", () => { ws.isAlive = true; });
    if (!quizLiveEngine.attachPublic(room, ws)) ws.close(1008, "sala indisponivel");
    ws.on("message", data => {
      try {
        const message=JSON.parse(String(data));
        if(message.type==="quiz_narration_finished") quizLiveEngine.narrationFinished(room,message.match_id,Number(message.question_no));
      } catch { /* A fonte pública aceita somente confirmação de fim da narração. */ }
    });
    return;
  }

  ws.close(1008, "rota invalida");
});

