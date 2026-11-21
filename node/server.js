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
const auth = require("./auth");
const corda = require("./lib/corda");
const contextoPublic = require("./routes/contexto");
const { createQuizService } = require("./lib/quiz-live");

const logstore = require("./lib/logstore");
const interactions = require("./lib/interactions");
const levels = require("./lib/levels");
const sessionGuard = require("./lib/session-guard");
const liveLikesState = require("./lib/live-likes-state");
const liveLikesPersistTimers = new Map();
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
const integrationSecrets = require("./lib/integration-secrets");
const checkoutConfig = require("./lib/checkout-config");
const apiCosts = require("./lib/api-costs");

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
app.use(express.static(PUBLIC_DIR));
express.static.mime.define({ "image/webp": ["webp"] });
app.get("/sons-mobile/manifest.json", (req, res) => res.sendFile(path.join(PUBLIC_DIR, "mobile-sounds-manifest.json")));
app.get("/sons-mobile/sw.js", (req, res) => {
  res.set("Service-Worker-Allowed", "/sons-mobile/");
  res.type("application/javascript").sendFile(path.join(PUBLIC_DIR, "mobile-sounds-sw.js"));
});
app.use("/gift-images", express.static(path.join(__dirname, "public", "gift-images"), { maxAge: "1d" }));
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
    for (const list of [tenant.logClients, tenant.browserClients]) {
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

const GIFT_TAGS_PATH = path.join(__dirname, "gift-tags.json");
const GIFT_IMAGE_MAP_PATH = path.join(__dirname, "public", "gift-image-map.json");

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
        interactions.openSession(tenant, p);
        const rankingReset = liveLikesState.ensureRoomState(tenant, p.room_id, p.new_live === true);
        if (rankingReset) {
          tenant.gameState.likes_ranking = [];
          tenant.gameState.likes_ranking_all = [];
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
        if (changed || rankingRoomChanged || tenant.currentRoomId !== previousRoomId)
          scheduleLiveLikesStatePersistence(tenant);
        return;
      }
      if (gameMsg.type === "likes_activity") {
        // Atividade da fonte de likes é efêmera: entrega apenas aos overlays
        // autenticados do tenant, sem alterar estado/ranking ou inundar os logs.
        broadcastToClients(tenant.browserClients, gameMsg);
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
process.on("SIGINT", () => { killDaemon(); process.exit(); });
process.on("SIGTERM", () => { killDaemon(); process.exit(); });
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
    const derived = db.getGiftTagsDerived();
    if (derived && derived.length) return derived;
  } catch {}
  try {
    return JSON.parse(fs.readFileSync(GIFT_TAGS_PATH, "utf-8"));
  } catch {
    return [];
  }
}

function readGiftImageMap() {
  try {
    const derived = db.getGiftImageMapDerived();
    if (derived && Object.keys(derived).length) return derived;
  } catch {}
  try {
    return JSON.parse(fs.readFileSync(GIFT_IMAGE_MAP_PATH, "utf-8"));
  } catch {
    return {};
  }
}

function readTenantGiftConfig(tenantId) {
  return db.getTenantGiftConfig(tenantId);
}

const DEFAULT_SETTINGS = db.DEFAULT_SETTINGS;

function readTenantSettings(tenantId) {
  return db.getTenantSettings(tenantId);
}

function normalizeSettings(raw) {
  const out = { ...DEFAULT_SETTINGS };
  if (raw && typeof raw === "object") {
    if (typeof raw.apenas_seguidores === "boolean") out.apenas_seguidores = raw.apenas_seguidores;
    if (typeof raw.apenas_heart_me === "boolean") out.apenas_heart_me = raw.apenas_heart_me;
    let dica = typeof raw.pct_dica === "number" ? raw.pct_dica : parseInt(raw.pct_dica, 10);
    if (!Number.isFinite(dica)) dica = DEFAULT_SETTINGS.pct_dica;
    dica = Math.max(0, Math.min(100, dica));
    out.pct_dica = dica;
    out.pct_charada = 100 - dica;

    let rate = typeof raw.tts_rate === "number" ? raw.tts_rate : parseFloat(raw.tts_rate);
    if (!Number.isFinite(rate)) rate = DEFAULT_SETTINGS.tts_rate;
    out.tts_rate = Math.max(0.1, Math.min(10, rate));
    let volume = typeof raw.tts_volume === "number" ? raw.tts_volume : parseFloat(raw.tts_volume);
    if (!Number.isFinite(volume)) volume = DEFAULT_SETTINGS.tts_volume;
    out.tts_volume = Math.max(0, Math.min(3, volume));
    out.tts_voice = typeof raw.tts_voice === "string" ? raw.tts_voice.trim() : "";
    if (typeof raw.chat_narr_enabled === "boolean") out.chat_narr_enabled = raw.chat_narr_enabled;
    if (raw.chat_narr_mode === "no_guesses") out.chat_narr_mode = "exclude";
    else if (["all", "exclude", "only"].includes(raw.chat_narr_mode)) out.chat_narr_mode = raw.chat_narr_mode;
    if (typeof raw.chat_narr_char === "string") {
      out.chat_narr_char = raw.chat_narr_char.slice(0, 1) || "#";
    }
    if (["all", "prefix"].includes(raw.chat_narr_expressive_mode)) out.chat_narr_expressive_mode = raw.chat_narr_expressive_mode;
    if (["standard", "expressive", "both"].includes(raw.chat_narr_voice_strategy)) out.chat_narr_voice_strategy = raw.chat_narr_voice_strategy;
    if (typeof raw.chat_narr_expressive_prefix === "string") {
      const prefix = raw.chat_narr_expressive_prefix.trim().slice(0, 1);
      out.chat_narr_expressive_prefix = prefix && !/\s/u.test(prefix) ? prefix : "!";
    }
    if (["#", "!", ""].includes(raw.command_prefix)) out.command_prefix = raw.command_prefix;
    if (typeof raw.auto_round === "boolean") out.auto_round = raw.auto_round;
    let pause = parseInt(raw.auto_round_pause, 10);
    if (Number.isFinite(pause)) out.auto_round_pause = Math.max(5, Math.min(300, pause));
    if (typeof raw.riddle_auto_narrate === "boolean") out.riddle_auto_narrate = raw.riddle_auto_narrate;
    let tapMeta = parseInt(raw.tap_meta, 10);
    if (Number.isFinite(tapMeta)) out.tap_meta = Math.max(50, Math.min(100000, tapMeta));
    if (typeof raw.boss_mode === "boolean") out.boss_mode = raw.boss_mode;
  }
  return out;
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

// ---------------- Planos e Assinaturas (Mercado Pago) ----------------

const MP_API = "https://api.mercadopago.com";
const mpAccessToken = () => integrationSecrets.read("mercadopago").secret;
const mpWebhookSecret = () => integrationSecrets.read("mercadopago_webhook").secret;

const PLANS = {
  free: { code: "free", name: "Free", price_cents: 0, period: "none", description: "Conta gratuita com recursos basicos" },
  pro_mensal: { code: "pro_mensal", name: "Pro Mensal", price_cents: 2990, period: "monthly", description: "Pro por R$ 29,90/mes" },
  pro_anual: { code: "pro_anual", name: "Pro Anual", price_cents: 29990, period: "yearly", description: "Pro por R$ 299,90/ano (desconto)" },
};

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
  getDaemonStarsgKey: () => DAEMON_ENV.STARSG_API_KEY, log: processLog });

app.get("/api/plans", (req, res) => {
  res.json({ success: true, plans: Object.values(PLANS).map(({ price_cents, ...p }) => ({ ...p, price: (price_cents / 100).toFixed(2) })) });
});

app.get("/api/billing", auth.requireAuth, (req, res) => {
  const u = db.getUserById(req.user.id);
  res.json({
    success: true,
    plan: u.plan,
    subscription_status: u.subscription_status,
    plan_expires_at: u.plan_expires_at || null,
    plans: Object.values(PLANS).map(({ price_cents, ...p }) => ({ ...p, price: (price_cents / 100).toFixed(2) })),
  });
});

app.post("/api/billing/checkout", auth.requireAuth, async (req, res) => {
  const plan = PLANS[req.body && req.body.plan];
  if (!plan || plan.code === "free") return res.json({ success: false, error: "Plano invalido" });
  if (!mpAccessToken()) return res.json({ success: false, error: "Pagamento nao configurado (MP_ACCESS_TOKEN)" });
  const u = db.getUserById(req.user.id);
  const frequency = plan.period === "yearly" ? 12 : 1;
  const payload = {
    reason: `Assinatura Contexto - ${plan.name}`,
    external_reference: String(u.id),
    payer_email: u.email,
    auto_recurring: {
      frequency,
      frequency_type: "months",
      transaction_amount: plan.price_cents / 100,
      currency_id: "BRL",
    },
    back_url: `${checkoutConfig.read().publicBaseUrl}/painel`,
    notification_url: `${checkoutConfig.read().publicBaseUrl}/api/webhooks/mercadopago`,
    status: "pending",
  };
  try {
    const r = await mpFetch("/preapproval", { method: "POST", body: JSON.stringify(payload) });
    if (![200, 201].includes(r.status)) {
      return res.json({ success: false, error: `Mercado Pago: ${r.data && (r.data.message || r.data.error) || r.status}` });
    }
    db.updateUser(u.id, { subscription_id: r.data.id, subscription_status: "pending", plan });
    res.json({ success: true, checkout_url: r.data.init_point, preapproval_id: r.data.id });
  } catch (e) {
    res.json({ success: false, error: e.message });
  }
});

app.post("/api/webhooks/mercadopago", async (req, res) => {
  const body = req.body || {};
  const dataId = (body.data && body.data.id) || req.query["data.id"] || req.query.id;

  // Validação opcional de assinatura (se MP_WEBHOOK_SECRET estiver configurado)
  const webhookSecret = mpWebhookSecret();
  if (webhookSecret) {
    try {
      const sigHeader = req.headers["x-signature"] || "";
      const reqId = req.headers["x-request-id"] || "";
      const ts = (sigHeader.match(/ts=(\d+)/) || [])[1] || "";
      const v1 = (sigHeader.match(/v1=([a-f0-9]+)/) || [])[1] || "";
      const manifest = `id:${dataId};request-id:${reqId};ts:${ts};`;
      const expected = crypto.createHmac("sha256", webhookSecret).update(manifest).digest("hex");
      const ok = v1 && expected && v1.length === expected.length &&
        crypto.timingSafeEqual(Buffer.from(v1, "utf8"), Buffer.from(expected, "utf8"));
      if (!ok) {
        processLog({ category: "error", level: "warning", event: "billing.webhook.signature_invalid",
          message: "Webhook de pagamento rejeitado por assinatura inválida.", code: "BILLING_SIGNATURE_INVALID",
          details: { provider_event_id: dataId } });
        return res.status(401).json({ success: false, error: "Assinatura invalida" });
      }
    } catch (e) {
      return res.status(401).json({ success: false, error: "Assinatura invalida" });
    }
  }

  res.status(200).json({ success: true });
  const topic = body.type || body.action || req.query.type || req.query.topic || "";
  if (String(topic).toLowerCase().includes("payment") && dataId) {
    await ttsCreditRoutes.handlePaymentWebhook(dataId);
    return;
  }
  if (!String(topic).toLowerCase().includes("preapproval") || !dataId) return;
  try {
    const r = await mpFetch(`/preapproval/${dataId}`);
    if (r.status !== 200) return;
    const p = r.data;
    const userId = parseInt(p.external_reference, 10);
    if (!userId) return;
    const u = db.getUserById(userId);
    if (!u) return;
    const status = p.status;
    let expiresAt = null;
    if (p.next_payment_date) expiresAt = p.next_payment_date;
    if (status === "authorized") {
      db.updateUser(userId, { subscription_status: "active", status: "active", subscription_id: dataId, plan_expires_at: expiresAt || u.plan_expires_at });
    } else {
      db.updateUser(userId, { subscription_status: status, subscription_id: dataId });
      if (["cancelled", "expired"].includes(status)) {
        db.updateUser(userId, { status: "disabled" });
      }
    }
  } catch (e) {}
});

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

// ---------------- Tenant settings (Preferências de Jogo) ----------------

app.get("/api/settings", auth.requireAuth, (req, res) => {
  res.json({ success: true, settings: readTenantSettings(req.user.id) });
});

app.post("/api/settings", auth.requireAuth, (req, res) => {
  // Merge defensivo sobre o que já está no banco: campos ausentes mantêm o valor
  // persistido (não voltam ao default), reduzindo clobber entre abas/dispositivos.
  const current = readTenantSettings(req.user.id);
  const settings = normalizeSettings({ ...current, ...((req.body && req.body.settings) || {}) });
  try {
    db.saveTenantSettings(req.user.id, settings);
    const tenant = getTenant(req.user.id);
    tenant.gameState.settings = settings;
    daemonSend({ cmd: "update_settings", tenant_id: req.user.id, settings });
    res.json({ success: true, settings });
  } catch (e) {
    res.json({ success: false, error: e.message });
  }
});

// ---------------- Layout da sobreposição de ranking de curtidas ----------------

function requireActiveLikesOverlayAccount(req, res, next) {
  const user = db.getUserById(req.user.id);
  if (!user || user.status !== "active") {
    return res.status(401).json({ success: false, error: "Conta invalida" });
  }
  next();
}

function requireLikesOverlayVersion(req, res, next) {
  const version = String(req.query.version || "v3");
  if (version !== "v2" && version !== "v3") {
    return res.status(400).json({ success: false, error: "Versao deve ser v2 ou v3" });
  }
  req.likesOverlayVersion = version;
  next();
}

app.get("/api/likes-overlay/layout", auth.requireAuth, requireActiveLikesOverlayAccount, requireLikesOverlayVersion, (req, res) => {
  res.set("Cache-Control", "no-store");
  res.json({
    success: true,
    version: req.likesOverlayVersion,
    layout: db.getLikesOverlayLayout(req.user.id, req.likesOverlayVersion),
    options: db.LIKES_OVERLAY_OPTIONS,
    defaults: db.DEFAULT_LIKES_OVERLAY_LAYOUT,
  });
});

app.post("/api/likes-overlay/layout", auth.requireAuth, requireActiveLikesOverlayAccount, requireLikesOverlayVersion, (req, res) => {
  const layout = req.body && req.body.layout;
  if (!layout || typeof layout !== "object" || Array.isArray(layout)) {
    return res.status(400).json({ success: false, error: "Layout invalido" });
  }
  try {
    const version = req.likesOverlayVersion;
    // Valida/normaliza os campos (x/y/scale/count + personalização). Valores
    // inválidos lançam e viram 400 (sem aceitar CSS arbitrário).
    const saved = db.saveLikesOverlayLayout(req.user.id, version, layout);
    const tenant = getTenant(req.user.id);
    broadcastToClients(tenant.browserClients, { type: "likes_overlay_layout", version, layout: saved });
    res.json({ success: true, version, layout: saved });
  } catch (e) {
    if (e instanceof RangeError) return res.status(400).json({ success: false, error: "Versao invalida" });
    return res.status(400).json({ success: false, error: e.message || "Layout invalido" });
  }
});

const giftRankingLayoutLogWindows = new Map();
function logGiftRankingLayoutSaved(tenantId, layout) {
  const pending = giftRankingLayoutLogWindows.get(tenantId);
  if (pending) {
    pending.layout = layout;
    pending.suppressed_count += 1;
    return;
  }
  const state = { layout, suppressed_count: 0 };
  giftRankingLayoutLogWindows.set(tenantId, state);
  const timer = setTimeout(() => {
    giftRankingLayoutLogWindows.delete(tenantId);
    logStructuredEvent(getTenant(tenantId), {
      category: "diagnostic", level: "debug", event: "overlay.gift_ranking_layout.saved",
      message: "Preferências do ranking de diamantes atualizadas.", code: "LAYOUT_SAVED",
      details: { ...state.layout, suppressed_count: state.suppressed_count },
    });
  }, 2000);
  timer.unref?.();
}

app.get("/api/gift-ranking/layout", auth.requireAuth, requireActiveLikesOverlayAccount, (req, res) => {
  res.set("Cache-Control", "no-store");
  return res.json({
    success: true,
    layout: db.getGiftRankingOverlayLayout(req.user.id),
    defaults: db.DEFAULT_GIFT_RANKING_OVERLAY_LAYOUT,
    configured: db.hasGiftRankingOverlayLayout(req.user.id),
  });
});

app.post("/api/gift-ranking/layout", auth.requireAuth, requireActiveLikesOverlayAccount, (req, res) => {
  const layout = req.body && req.body.layout;
  if (!layout || typeof layout !== "object" || Array.isArray(layout)) {
    logStructuredEvent(getTenant(req.user.id), {
      category: "notice", level: "warning", event: "overlay.gift_ranking_layout.rejected",
      message: "A configuração do ranking de diamantes foi rejeitada.", code: "INVALID_LAYOUT",
    });
    return res.status(400).json({ success: false, error: "Layout invalido" });
  }
  let normalized;
  try {
    normalized = db.normalizeGiftRankingOverlayLayout(layout, true);
  } catch (error) {
    logStructuredEvent(getTenant(req.user.id), {
      category: "notice", level: "warning", event: "overlay.gift_ranking_layout.rejected",
      message: "A configuração do ranking de diamantes foi rejeitada.", code: "INVALID_LAYOUT",
    });
    return res.status(400).json({ success: false, error: error.message || "Layout invalido" });
  }
  try {
    const saved = db.saveGiftRankingOverlayLayout(req.user.id, normalized);
    const tenant = getTenant(req.user.id);
    broadcastToClients(tenant.browserClients, { type: "gift_ranking_layout", layout: saved });
    logGiftRankingLayoutSaved(req.user.id, saved);
    return res.json({ success: true, layout: saved });
  } catch (error) {
    logStructuredEvent(getTenant(req.user.id), {
      category: "error", level: "error", event: "overlay.gift_ranking_layout.failed",
      message: "Não foi possível salvar os ajustes do ranking de diamantes.", code: "LAYOUT_SAVE_FAILED",
    });
    return res.status(500).json({ success: false, error: "Não foi possível salvar os ajustes." });
  }
});

const giftRankingVerticalLayoutLogWindows = new Map();
function logGiftRankingVerticalLayoutSaved(tenantId, layout) {
  const pending = giftRankingVerticalLayoutLogWindows.get(tenantId);
  if (pending) {
    pending.layout = layout;
    pending.suppressed_count += 1;
    return;
  }
  const state = { layout, suppressed_count: 0 };
  giftRankingVerticalLayoutLogWindows.set(tenantId, state);
  const timer = setTimeout(() => {
    giftRankingVerticalLayoutLogWindows.delete(tenantId);
    logStructuredEvent(getTenant(tenantId), {
      category: "diagnostic", level: "debug", event: "overlay.gift_ranking_vertical_layout.saved",
      message: "Preferências do ranking vertical de diamantes atualizadas.", code: "LAYOUT_SAVED",
      details: { ...state.layout, suppressed_count: state.suppressed_count },
    });
  }, 2000);
  timer.unref?.();
}

app.get("/api/gift-ranking/vertical-layout", auth.requireAuth, requireActiveLikesOverlayAccount, (req, res) => {
  res.set("Cache-Control", "no-store");
  const configured = db.hasGiftRankingVerticalOverlayLayout(req.user.id);
  return res.json({
    success: true,
    // A primeira visita do V4 herda a posição atual do V3, que antes era
    // compartilhada. O painel grava esse ponto de partida como preferência V4.
    layout: configured
      ? db.getGiftRankingVerticalOverlayLayout(req.user.id)
      : db.getGiftRankingOverlayLayout(req.user.id),
    defaults: db.DEFAULT_GIFT_RANKING_VERTICAL_OVERLAY_LAYOUT,
    configured,
  });
});

app.post("/api/gift-ranking/vertical-layout", auth.requireAuth, requireActiveLikesOverlayAccount, (req, res) => {
  const layout = req.body && req.body.layout;
  if (!layout || typeof layout !== "object" || Array.isArray(layout)) {
    logStructuredEvent(getTenant(req.user.id), {
      category: "notice", level: "warning", event: "overlay.gift_ranking_vertical_layout.rejected",
      message: "A configuração do ranking vertical foi rejeitada.", code: "INVALID_LAYOUT",
    });
    return res.status(400).json({ success: false, error: "Layout invalido" });
  }
  let normalized;
  try {
    normalized = db.normalizeGiftRankingVerticalOverlayLayout(layout, true);
  } catch (error) {
    logStructuredEvent(getTenant(req.user.id), {
      category: "notice", level: "warning", event: "overlay.gift_ranking_vertical_layout.rejected",
      message: "A configuração do ranking vertical foi rejeitada.", code: "INVALID_LAYOUT",
    });
    return res.status(400).json({ success: false, error: error.message || "Layout invalido" });
  }
  try {
    const saved = db.saveGiftRankingVerticalOverlayLayout(req.user.id, normalized);
    const tenant = getTenant(req.user.id);
    broadcastToClients(tenant.browserClients, { type: "gift_ranking_vertical_layout", layout: saved });
    logGiftRankingVerticalLayoutSaved(req.user.id, saved);
    return res.json({ success: true, layout: saved });
  } catch (error) {
    logStructuredEvent(getTenant(req.user.id), {
      category: "error", level: "error", event: "overlay.gift_ranking_vertical_layout.failed",
      message: "Não foi possível salvar os ajustes do ranking vertical.", code: "LAYOUT_SAVE_FAILED",
    });
    return res.status(500).json({ success: false, error: "Não foi possível salvar os ajustes." });
  }
});

app.get("/api/presenter-level/layout", auth.requireAuth, requireActiveLikesOverlayAccount, (req, res) => {
  res.set("Cache-Control", "no-store");
  res.json({
    success: true,
    layout: db.getPresenterLevelOverlayLayout(req.user.id),
    defaults: db.DEFAULT_PRESENTER_LEVEL_OVERLAY_LAYOUT,
  });
});

app.post("/api/presenter-level/layout", auth.requireAuth, requireActiveLikesOverlayAccount, (req, res) => {
  const layout = req.body && req.body.layout;
  if (!layout || typeof layout !== "object" || Array.isArray(layout)) {
    return res.status(400).json({ success: false, error: "Layout invalido" });
  }
  try {
    const saved = db.savePresenterLevelOverlayLayout(req.user.id, layout);
    broadcastToClients(getTenant(req.user.id).browserClients, { type: "presenter_level_layout", layout: saved });
    return res.json({ success: true, layout: saved });
  } catch (error) {
    return res.status(400).json({ success: false, error: error.message || "Layout invalido" });
  }
});

app.post("/api/presenter-level/test", auth.requireAuth, (req, res) => {
  const tenant = getTenant(req.user.id);
  const scenarios = {
    "same-tier": { before: 23, after: 24 },
    "tier-change": { before: 29, after: 30 },
  };
  const scenario = req.body?.scenario || "tier-change";
  const transition = scenarios[scenario];
  if (!transition) {
    return res.status(400).json({ success: false, error: "Cenario de teste invalido" });
  }
  const axis = req.body?.axis || "gifter";
  if (!["gifter", "fanclub"].includes(axis)) {
    return res.status(400).json({ success: false, error: "Eixo de nivel invalido" });
  }
  const delivered = broadcastToClients(tenant.browserClients, {
    type: "level_up",
    axis,
    before: transition.before,
    after: transition.after,
    user: `tikplay-test-${scenario}`,
    nickname: "Teste TikPlay",
    avatar: "",
    room_id: tenant.currentRoomId || "",
    test: true,
  });
  if (!delivered) {
    return res.json({ success: false, error: "Nenhuma fonte de sobreposição está conectada. Abra o link no OBS e tente novamente." });
  }
  res.json({ success: true, delivered });
});

// ---------------- TTS (voz do servidor) ----------------

require("./routes/elevenlabs")(app, { db, auth, daemonSend, requireFeature,
  log: (id, entry) => logStructuredEvent(getTenant(id), entry),
});

const TTS_VOICES = [
  { key: "edge_antonio", label: "Antonio" },
  { key: "edge_francisca", label: "Francisca" },
];

app.get("/api/tts/voices", auth.requireAuth, (req, res) => {
  res.json({ success: true, voices: TTS_VOICES });
});

app.post("/api/tts/test", auth.requireAuth, (req, res) => {
  const rate = req.body && typeof req.body.rate === "number" ? req.body.rate : 1.0;
  const voice = req.body && typeof req.body.voice === "string" ? req.body.voice : "gtts";
  const ok = daemonSend({ cmd: "tts_test", tenant_id: req.user.id, rate, voice });
  if (!ok) {
    return res.json({ success: false, error: "Servico Python indisponivel" });
  }
  res.json({ success: true });
});

// ---------------- Game state / history ----------------

function loadTenantGameState(tenantId) {
  const user = db.getUserById(tenantId);
  if (!user) return null;
  const tenant = getTenant(tenantId);
  const liveGifts = tenant.gameState.hint_gifts || [];
  const savedGifts = (readTenantGiftConfig(tenantId).hint_gifts || []);
  const liveRiddles = tenant.gameState.riddle_gifts || [];
  const savedRiddles = (readTenantGiftConfig(tenantId).riddle_gifts || []);
  return {
    ...tenant.gameState,
    hint_gifts: savedGifts.length ? savedGifts : liveGifts,
    riddle_gifts: savedRiddles.length ? savedRiddles : liveRiddles,
    settings: readTenantSettings(tenantId),
    current_word: tenant.currentWord,
    python_connected: !!tenant.currentStatus && tenant.currentStatus.state === "connected",
    last_status: tenant.currentStatus,
  };
}

app.get("/api/game-state", auth.requireAuth, (req, res) => {
  res.json({ success: true, ...loadTenantGameState(req.user.id) });
});

// ---------------- Batalha (jogo BATALHA) ----------------

function battleTenantId(req) {
  const token = auth.extractToken(req);
  if (token) {
    try { return auth.verifyToken(token).id; } catch {}
  }
  return null;
}

app.get("/api/battle/state", auth.requireAuth, (req, res) => {
  const tid = req.user.id;
  const tenant = tenants.get(tid);
  const battle = (tenant && tenant.gameState && tenant.gameState.battle) || { active: false, duration: 180, remaining: 0, leaders: null };
  const ranking = db.getBattlePlayers(tid, 8);
  res.json({ success: true, battle, ranking });
});

app.get("/api/battle/ranking", auth.requireAuth, (req, res) => {
  const tid = req.user.id;
  res.json({ success: true, ranking: db.getBattlePlayers(tid, 8) });
});

app.post("/api/battle/start", auth.requireAuth, requireFeature("batalha"), (req, res) => {
  if (!liveOnline(tenants.get(req.user.id))) {
    return res.json({ success: false, error: "Live offline — conecte a live antes de iniciar a BATALHA" });
  }
  const duration = Math.max(10, Math.min(600, parseInt((req.body && req.body.duration), 10) || 180));
  const ok = daemonSend({ cmd: "battle_start", tenant_id: req.user.id, duration });
  if (!ok) return res.json({ success: false, error: "Servico Python indisponivel" });
  res.json({ success: true, duration });
});

app.post("/api/battle/stop", auth.requireAuth, (req, res) => {
  const ok = daemonSend({ cmd: "battle_stop", tenant_id: req.user.id });
  if (!ok) return res.json({ success: false, error: "Servico Python indisponivel" });
  res.json({ success: true });
});

app.post("/api/battle/reset", auth.requireAuth, (req, res) => {
  db.resetBattle(req.user.id);
  const tenant = tenants.get(req.user.id);
  if (tenant) broadcastToClients(tenant.browserClients, { type: "battle_reset" });
  res.json({ success: true });
});

app.get("/api/battle/weekly", auth.requireAuth, (req, res) => {
  res.json({ success: true, weekly: db.getBattleWeeklyWinners(req.user.id, 5) });
});

app.get("/api/battle/history", auth.requireAuth, (req, res) => {
  res.json({
    success: true,
    ...db.getBattleHistory(req.user.id, {
      page: req.query.page,
      pageSize: req.query.pageSize,
      search: req.query.search,
      from: req.query.from,
      to: req.query.to,
      room: req.query.room,
    }),
  });
});

app.get("/api/battle/report", auth.requireAuth, (req, res) => {
  const roomId = String(req.query.room_id || "").trim();
  if (!roomId) return res.json({ success: false, error: "room_id obrigatorio" });
  res.json({ success: true, report: db.getBattleReport(req.user.id, roomId) });
});

app.get("/api/battle/live-ranking", auth.requireAuth, (req, res) => {
  const tid = req.user.id;
  const tenant = tenants.get(tid);
  const liveRoom = (tenant && tenant.currentStatus && tenant.currentStatus.room_id) || "";
  if (!liveRoom) return res.json({ success: true, live_room_id: "", ranking: { taps: [], coins: [] } });
  res.json({ success: true, live_room_id: liveRoom, ranking: db.getBattleLiveRanking(tid, liveRoom, 10) });
});

app.get("/api/history", auth.requireAuth, (req, res) => {
  const user = req.user.id;
  const th = db.getTenantHistory(user);
  const games = db.getGamesPaged(user, {
    page: req.query.page,
    pageSize: req.query.pageSize,
    search: req.query.search,
    from: req.query.from,
    to: req.query.to,
  });
  res.json({ games, played: th.played_words, last_id: th.last_id });
});

app.get("/api/winners", auth.requireAuth, (req, res) => {
  const ranking = db.getWeeklyWins(req.user.id, 10);
  res.json({ success: true, ranking });
});

app.get("/api/ranking-live", auth.requireAuth, (req, res) => {
  const tenant = tenants.get(req.user.id);
  const liveRoom = (tenant && tenant.currentStatus && tenant.currentStatus.room_id) || "";
  if (!liveRoom) return res.json({ success: true, live_room_id: "", ranking: [] });
  const ranking = db.getLiveWins(req.user.id, liveRoom, 10);
  res.json({ success: true, live_room_id: liveRoom, ranking });
});

// ---------------- Game control ----------------

app.post("/api/new-game", auth.requireAuth, (req, res) => {
  const tenantId = req.user.id;
  const traceId = crypto.randomUUID();
  const user = db.getUserById(tenantId);
  if (user && !featureAllowed(user, "games")) {
    logPalavraDebug(tenants.get(tenantId), "start.rejected", { reason: "feature_unavailable", trace_id: traceId });
    return res.status(403).json({ success: false, error: "Funcionalidade nao liberada para sua conta", trace_id: traceId });
  }
  const tenant = tenants.get(tenantId);
  const gs = tenant && tenant.gameState || {};
  const gameInProgress = !!(gs.active && !gs.finished);
  logPalavraDebug(tenant, "start.click", {
    game_id: gs.game_id || null,
    trace_id: traceId,
    current_status: gameInProgress ? "running" : (gs.finished ? "finished" : "idle"),
    guess_count: Number(gs.guess_count) || 0,
    room_id: tenant && tenant.currentStatus && tenant.currentStatus.room_id || null,
  });
  if (gameInProgress) {
    logPalavraDebug(tenant, "start.replaces_in_progress", {
      game_id: gs.game_id || null,
      trace_id: traceId,
      guess_count: Number(gs.guess_count) || 0,
    });
  }
  if (!liveOnline(tenant)) {
    logPalavraDebug(tenant, "start.rejected", { reason: "live_offline", game_id: gs.game_id || null, trace_id: traceId });
    return res.json({ success: false, error: "Live offline — conecte a live antes de iniciar a Palavra Secreta", trace_id: traceId });
  }
  const config = readTenantGiftConfig(tenantId);
  const ok = daemonSend({
    cmd: "new_game",
    tenant_id: tenantId,
    trace_id: traceId,
    hint_gifts: config.hint_gifts || [],
    riddle_gifts: config.riddle_gifts || [],
    size_gift: config.size_gift || "",
    letter_gift: config.letter_gift || "",
  });
  if (!ok) {
    logPalavraDebug(tenant, "start.rejected", { reason: "daemon_unavailable", game_id: gs.game_id || null, trace_id: traceId });
    return res.json({ success: false, error: "Servico Python indisponivel", trace_id: traceId });
  }
  logPalavraDebug(tenant, "start.queued", { replaces_game_id: gs.game_id || null, trace_id: traceId });
  res.json({ success: true, trace_id: traceId });
});

app.post("/api/end-game", auth.requireAuth, (req, res) => {
  const tenantId = req.user.id;
  const traceId = crypto.randomUUID();
  const tenant = tenants.get(tenantId);
  const gs = tenant && tenant.gameState || {};
  logPalavraDebug(tenant, "end.click", {
    game_id: gs.game_id || null,
    trace_id: traceId,
    current_status: gs.active ? (gs.finished ? "finished" : "running") : "idle",
    guess_count: Number(gs.guess_count) || 0,
  });
  if (!gs.active || gs.finished) {
    logPalavraDebug(tenant, "end.rejected", { reason: "game_not_active", game_id: gs.game_id || null, trace_id: traceId });
    return res.json({ success: false, error: "Não há uma partida ativa para encerrar", trace_id: traceId });
  }
  if (!tenant || !tenant.sessionStarted || !tenant.activeDaemonSessionId) {
    logPalavraDebug(tenant, "end.rejected", { reason: "session_unavailable", game_id: gs.game_id || null, trace_id: traceId });
    return res.json({ success: false, error: "A sessão do jogo não está disponível para encerrar a partida", trace_id: traceId });
  }
  const ok = daemonSend({
    cmd: "end_game",
    tenant_id: tenantId,
    trace_id: traceId,
  });
  if (!ok) {
    logPalavraDebug(tenant, "end.rejected", { reason: "daemon_unavailable", game_id: gs.game_id || null, trace_id: traceId });
    return res.json({ success: false, error: "Servico Python indisponivel", trace_id: traceId });
  }
  logPalavraDebug(tenant, "end.queued", {
    game_id: gs.game_id || null,
    trace_id: traceId,
    connection_state: tenant.currentStatus && tenant.currentStatus.state || "unknown",
  });
  res.json({ success: true, trace_id: traceId });
});

app.post("/api/game/manual-action", auth.requireAuth, (req, res) => {
  const tenantId = req.user.id;
  const traceId = crypto.randomUUID();
  const action = (req.body && req.body.action) || "";
  const cmd = action === "riddle" ? "manual_riddle" : action === "hint" ? "manual_hint" : null;
  const tenant = tenants.get(tenantId);
  const gs = tenant && tenant.gameState || {};
  logPalavraDebug(tenant, "manual_action.click", {
    action: action || null,
    trace_id: traceId,
    game_id: gs.game_id || null,
    game_status: gs.active ? (gs.finished ? "finished" : "running") : "idle",
    guess_count: Number(gs.guess_count) || 0,
  });
  if (!cmd) {
    logPalavraDebug(tenant, "manual_action.rejected", { action: action || null, reason: "invalid_action", trace_id: traceId });
    return res.json({ success: false, error: "action invalida (use hint ou riddle)", trace_id: traceId });
  }
  if (!liveOnline(tenant)) {
    logPalavraDebug(tenant, "manual_action.rejected", { action, reason: "live_offline", game_id: gs.game_id || null, trace_id: traceId });
    return res.json({ success: false, error: "Live offline — conecte a live antes de usar", trace_id: traceId });
  }
  const ok = daemonSend({ cmd, tenant_id: tenantId, trace_id: traceId });
  if (!ok) {
    logPalavraDebug(tenant, "manual_action.rejected", { action, reason: "daemon_unavailable", game_id: gs.game_id || null, trace_id: traceId });
    return res.json({ success: false, error: "Servico Python indisponivel", trace_id: traceId });
  }
  logPalavraDebug(tenant, "manual_action.queued", { action, game_id: gs.game_id || null, trace_id: traceId });
  res.json({ success: true, trace_id: traceId });
});

// ---------------- Caça Palavras ----------------

function cacaTenantId(req) {
  const token = auth.extractToken(req);
  if (token) {
    try { return auth.verifyToken(token).id; } catch {}
  }
  return null;
}

app.post("/api/caca/start", auth.requireAuth, requireFeature("caca"), (req, res) => {
  if (!liveOnline(tenants.get(req.user.id))) {
    return res.json({ success: false, error: "Live offline — conecte a live antes de iniciar o Caça Palavras" });
  }
  const count = Math.max(4, Math.min(16, parseInt((req.body && req.body.count), 10) || 10));
  const ok = daemonSend({ cmd: "caca_start", tenant_id: req.user.id, count });
  if (!ok) return res.json({ success: false, error: "Servico Python indisponivel" });
  res.json({ success: true });
});

app.post("/api/caca/stop", auth.requireAuth, (req, res) => {
  const ok = daemonSend({ cmd: "caca_stop", tenant_id: req.user.id });
  if (!ok) return res.json({ success: false, error: "Servico Python indisponivel" });
  res.json({ success: true });
});

app.post("/api/caca/config", auth.requireAuth, (req, res) => {
  const prefix = (req.body && typeof req.body.prefix === "string") ? req.body.prefix.trim().slice(0, 8) : "";
  const answerMode = ["word", "coordinates", "both"].includes(req.body && req.body.answer_mode) ? req.body.answer_mode : "both";
  const tenant = getTenant(req.user.id);
  const currentConfig = db.getCacaConfig(req.user.id);
  const showRanking = req.body && req.body.show_ranking !== undefined
    ? req.body.show_ranking === true
    : currentConfig.show_ranking;
  const display = req.body && req.body.display !== undefined ? req.body.display : currentConfig.display;
  let saved;
  try {
    saved = db.saveCacaConfig(req.user.id, { ...currentConfig, prefix, answer_mode: answerMode, show_ranking: showRanking, display });
  } catch (e) {
    return res.json({ success: false, error: e.message });
  }
  const ok = daemonSend({ cmd: "caca_config", tenant_id: req.user.id, prefix, answer_mode: answerMode, show_ranking: saved.show_ranking });
  if (!ok) return res.json({ success: false, error: "Servico Python indisponivel" });
  const cacaState = tenant.cacaState || { type: "caca_state", active: false, size: 10, board: [], words: [], found_count: 0, total: 0, finished: false };
  tenant.cacaState = { ...cacaState, answer_mode: answerMode, show_ranking: saved.show_ranking, display: saved.display };
  broadcastToClients(tenant.browserClients, tenant.cacaState);
  res.json({ success: true, ...saved });
});

app.get("/api/caca/config", auth.requireAuth, (req, res) => {
  res.json({ success: true, ...db.getCacaConfig(req.user.id) });
});

app.post("/api/caca/reveal", auth.requireAuth, (req, res) => {
  const start = String((req.body && req.body.start) || "").trim();
  const end = String((req.body && req.body.end) || "").trim();
  if (!start || !end) return res.json({ success: false, error: "start e end obrigatorios" });
  const ok = daemonSend({ cmd: "caca_reveal", tenant_id: req.user.id, start, end });
  if (!ok) return res.json({ success: false, error: "Servico Python indisponivel" });
  res.json({ success: true });
});

app.get("/api/caca/state", auth.requireAuth, (req, res) => {
  const tid = req.user.id;
  const tenant = tenants.get(tid);
  const st = (tenant && tenant.cacaState) || { active: false, size: 10, board: [], words: [], found_count: 0, total: 0, finished: false };
  const config = db.getCacaConfig(tid);
  res.json({ success: true, ...st, answer_mode: config.answer_mode, show_ranking: config.show_ranking, display: config.display });
});

app.get("/api/caca/weekly", auth.requireAuth, (req, res) => {
  const weekly = db.getCacaWeekly(req.user.id, 10);
  res.json({ success: true, weekly });
});

// ---------------- Jogo dos 3 Pontinhos ----------------

function tresTenantId(req) {
  const token = auth.extractToken(req);
  if (token) {
    try { return auth.verifyToken(token).id; } catch {}
  }
  return null;
}

app.post("/api/tres/start", auth.requireAuth, requireFeature("tres"), (req, res) => {
  const tenantId = req.user.id;
  const tenant = tenants.get(tenantId);
  const traceId = crypto.randomUUID();
  const suppliedWord = !!String((req.body && req.body.palavra) || "").trim();
  logStructuredEvent(tenant, {
    category: "game", level: "info", event: "tres.start.requested", game: "tres", trace_id: traceId,
    message: "Solicitação para iniciar 3 Dicas recebida.",
    details: { custom_word_supplied: suppliedWord },
  });
  if (!liveOnline(tenant)) {
    logStructuredEvent(tenant, {
      category: "notice", level: "warning", event: "tres.start.rejected", game: "tres", trace_id: traceId,
      code: "LIVE_OFFLINE", message: "3 Dicas não iniciou porque a live está offline.",
    });
    return res.json({ success: false, error: "Live offline — conecte a live antes de iniciar o Jogo dos 3 Pontinhos", trace_id: traceId });
  }
  const ok = daemonSend({ cmd: "tres_start", tenant_id: tenantId, trace_id: traceId, palavra: (req.body && req.body.palavra) || "" });
  if (!ok) {
    logStructuredEvent(tenant, {
      category: "error", level: "error", event: "tres.start.failed", game: "tres", trace_id: traceId,
      code: "DAEMON_UNAVAILABLE", message: "3 Dicas não iniciou porque o serviço de jogo está indisponível.",
    });
    return res.json({ success: false, error: "Servico Python indisponivel", trace_id: traceId });
  }
  logStructuredEvent(tenant, {
    category: "game", level: "info", event: "tres.start.queued", game: "tres", trace_id: traceId,
    message: "Solicitação de início de 3 Dicas enviada ao serviço de jogo.",
  });
  res.json({ success: true, trace_id: traceId });
});

app.post("/api/tres/stop", auth.requireAuth, (req, res) => {
  const tenantId = req.user.id;
  const tenant = tenants.get(tenantId);
  const traceId = crypto.randomUUID();
  logStructuredEvent(tenant, { category: "game", level: "info", event: "tres.stop.requested", game: "tres", trace_id: traceId, message: "Solicitação para parar 3 Dicas recebida." });
  const ok = daemonSend({ cmd: "tres_stop", tenant_id: tenantId, trace_id: traceId });
  if (!ok) {
    logStructuredEvent(tenant, { category: "error", level: "error", event: "tres.stop.failed", game: "tres", trace_id: traceId, code: "DAEMON_UNAVAILABLE", message: "Não foi possível enviar o comando para parar 3 Dicas." });
    return res.json({ success: false, error: "Servico Python indisponivel", trace_id: traceId });
  }
  logStructuredEvent(tenant, { category: "game", level: "info", event: "tres.stop.queued", game: "tres", trace_id: traceId, message: "Comando para parar 3 Dicas enviado." });
  res.json({ success: true, trace_id: traceId });
});

app.post("/api/tres/pause", auth.requireAuth, (req, res) => {
  const tenantId = req.user.id;
  const tenant = tenants.get(tenantId);
  const traceId = crypto.randomUUID();
  logStructuredEvent(tenant, { category: "game", level: "info", event: "tres.pause.requested", game: "tres", trace_id: traceId, message: "Solicitação para pausar 3 Dicas recebida." });
  const ok = daemonSend({ cmd: "tres_pause", tenant_id: tenantId, trace_id: traceId });
  if (!ok) {
    logStructuredEvent(tenant, { category: "error", level: "error", event: "tres.pause.failed", game: "tres", trace_id: traceId, code: "DAEMON_UNAVAILABLE", message: "Não foi possível enviar o comando para pausar 3 Dicas." });
    return res.json({ success: false, error: "Servico Python indisponivel", trace_id: traceId });
  }
  logStructuredEvent(tenant, { category: "game", level: "info", event: "tres.pause.queued", game: "tres", trace_id: traceId, message: "Comando para pausar 3 Dicas enviado." });
  res.json({ success: true, trace_id: traceId });
});

app.post("/api/tres/resume", auth.requireAuth, (req, res) => {
  const tenantId = req.user.id;
  const tenant = tenants.get(tenantId);
  const traceId = crypto.randomUUID();
  logStructuredEvent(tenant, { category: "game", level: "info", event: "tres.resume.requested", game: "tres", trace_id: traceId, message: "Solicitação para retomar 3 Dicas recebida." });
  const ok = daemonSend({ cmd: "tres_resume", tenant_id: tenantId, trace_id: traceId });
  if (!ok) {
    logStructuredEvent(tenant, { category: "error", level: "error", event: "tres.resume.failed", game: "tres", trace_id: traceId, code: "DAEMON_UNAVAILABLE", message: "Não foi possível enviar o comando para retomar 3 Dicas." });
    return res.json({ success: false, error: "Servico Python indisponivel", trace_id: traceId });
  }
  logStructuredEvent(tenant, { category: "game", level: "info", event: "tres.resume.queued", game: "tres", trace_id: traceId, message: "Comando para retomar 3 Dicas enviado." });
  res.json({ success: true, trace_id: traceId });
});

app.post("/api/tres/reset", auth.requireAuth, (req, res) => {
  const tenantId = req.user.id;
  const tenant = tenants.get(tenantId);
  const traceId = crypto.randomUUID();
  logStructuredEvent(tenant, { category: "game", level: "info", event: "tres.reset.requested", game: "tres", trace_id: traceId, message: "Solicitação para resetar 3 Dicas recebida." });
  const ok = daemonSend({ cmd: "tres_reset", tenant_id: tenantId, trace_id: traceId });
  if (!ok) {
    logStructuredEvent(tenant, { category: "error", level: "error", event: "tres.reset.failed", game: "tres", trace_id: traceId, code: "DAEMON_UNAVAILABLE", message: "Não foi possível enviar o comando para resetar 3 Dicas." });
    return res.json({ success: false, error: "Servico Python indisponivel" });
  }
  logStructuredEvent(tenant, { category: "game", level: "info", event: "tres.reset.queued", game: "tres", trace_id: traceId, message: "Comando para resetar 3 Dicas enviado." });
  res.json({ success: true, trace_id: traceId });
});

app.post("/api/tres/config", auth.requireAuth, (req, res) => {
  const config = (req.body && req.body.config) || {};
  const tenant = tenants.get(req.user.id);
  const traceId = crypto.randomUUID();
  logStructuredEvent(tenant, {
    category: "game", level: "info", event: "tres.config.save_requested", game: "tres", trace_id: traceId,
    message: "Solicitação para salvar a configuração de 3 Dicas recebida.",
    details: { size_gift_configured: !!config.size, letter_gift_configured: !!config.letter,
      ticket_configured: !!config.ticket, stage_times: config.stage_times || [120, 60, 30],
      stage_points: config.stage_points || [30, 20, 10] },
  });
  try {
    db.saveTresGiftConfig(req.user.id, {
      size: config.size || "",
      letter: config.letter || "",
      ticket: config.ticket || "",
      stage_times: config.stage_times || [120, 60, 30],
      stage_points: config.stage_points || [30, 20, 10],
    });
  } catch (e) {
    logStructuredEvent(tenant, {
      category: "error", level: "error", event: "tres.config.save_failed", game: "tres", trace_id: traceId,
      code: "TRES_CONFIG_SAVE_FAILED", message: "Não foi possível salvar a configuração de 3 Dicas.",
      details: { error_type: e && e.name || "Error" },
    });
    return res.json({ success: false, error: e.message, trace_id: traceId });
  }
  const ok = daemonSend({ cmd: "tres_config", tenant_id: req.user.id, trace_id: traceId, config });
  if (!ok) {
    logStructuredEvent(tenant, {
      category: "notice", level: "warning", event: "tres.config.apply_failed", game: "tres", trace_id: traceId,
      code: "DAEMON_UNAVAILABLE", message: "Configuração salva, mas não foi aplicada à rodada ativa.",
    });
    return res.json({ success: false, error: "Servico Python indisponivel", trace_id: traceId });
  }
  logStructuredEvent(tenant, {
    category: "game", level: "info", event: "tres.config.apply_queued", game: "tres", trace_id: traceId,
    message: "Configuração salva e enviada ao serviço de 3 Dicas.",
  });
  res.json({ success: true, trace_id: traceId });
});

app.get("/api/tres/config", auth.requireAuth, (req, res) => {
  res.json({ success: true, config: db.getTresGiftConfig(req.user.id) });
});

app.get("/api/tres/state", auth.requireAuth, (req, res) => {
  const tid = req.user.id;
  const tenant = tenants.get(tid);
  const st = (tenant && tenant.tresState) || {
    active: false, round_id: 0, stage: 0, stage_remaining: 0, stage_time: 0, stage_points: 0,
    paused: false, finished: false, timeout: false, palavra: null, palavra_len: 0, first_letter: "",
    size_revealed: false, first_letter_revealed: false, dicas: [], winner: null,
    gift_config: { size: "", letter: "", ticket: "" }, stage_times: [120, 60, 30], stage_points: [30, 20, 10],
  };
  res.json({ success: true, ...st });
});

app.get("/api/tres/weekly", auth.requireAuth, (req, res) => {
  res.json({ success: true, weekly: db.getTresWeekly(req.user.id, 10) });
});

// Testes VISUAIS do 3 Dicas — efeitos só na tela (não altera regras/pontuação/ranking)
app.post("/api/tres/test", auth.requireAuth, (req, res) => {
  const tenant = getTenant(req.user.id);
  const traceId = crypto.randomUUID();
  const action = String((req.body && req.body.action) || "").trim();
  const nickname = String((req.body && req.body.nickname) || "Streamer");
  const avatar = String((req.body && req.body.avatar) || "");
  const payload = { type: "tres_test", action, nickname, avatar, user: "streamer" };

  if (action === "dica") {
    payload.stage = Math.max(1, Math.min(3, parseInt((req.body && req.body.stage) || 1, 10) || 1));
  } else if (action === "presente") {
    payload.kind = (req.body && req.body.kind) === "letter" ? "letter" : "size";
    payload.len = Math.max(3, parseInt((req.body && req.body.len) || 7, 10) || 7);
    payload.letter = String((req.body && req.body.letter) || "A").charAt(0);
  } else if (action === "passe" || action === "apoiador") {
    /* entrou como apoiador */
  } else if (action === "vencedor") {
    payload.pontos = Math.max(1, parseInt((req.body && req.body.pontos) || 30, 10) || 30);
    payload.multiplicador = !!(req.body && req.body.multiplicador);
    payload.stage = Math.max(1, Math.min(3, parseInt((req.body && req.body.stage) || 1, 10) || 1));
    payload.palavra = String((req.body && req.body.palavra) || "PALAVRA");
  } else if (action === "timeout") {
    payload.palavra = String((req.body && req.body.palavra) || "Ninguém acertou");
  } else if (action === "ranking") {
    const fake = [
      { user: "top1", nickname: "Top 1", avatar: "", pontos: 240 },
      { user: "top2", nickname: "Top 2", avatar: "", pontos: 180 },
      { user: "top3", nickname: "Top 3", avatar: "", pontos: 150 },
      { user: "top4", nickname: "Top 4", avatar: "", pontos: 95 },
      { user: "top5", nickname: "Top 5", avatar: "", pontos: 60 },
    ];
    payload.weekly = fake;
  } else {
    logStructuredEvent(tenant, { category: "notice", level: "warning", event: "tres.test.rejected", game: "tres",
      trace_id: traceId, code: "TRES_TEST_ACTION_INVALID", message: "Ação de teste visual de 3 Dicas inválida.",
      details: { action: action.slice(0, 32) } });
    return res.json({ success: false, error: "Ação de teste inválida", trace_id: traceId });
  }

  broadcastToClients(tenant.browserClients, payload);
  logStructuredEvent(tenant, { category: "game", level: "info", event: "tres.test.sent", game: "tres",
    trace_id: traceId, message: "Teste visual de 3 Dicas enviado à sobreposição.",
    details: { action, stage: payload.stage || null, kind: payload.kind || null } });
  res.json({ success: true, trace_id: traceId });
});

// ---------------- Bichinho Virtual (V-Pet) ----------------

function vpetTenantId(req) {
  const token = auth.extractToken(req);
  if (token) {
    try { return auth.verifyToken(token).id; } catch {}
  }
  return null;
}

app.post("/api/vpet/start", auth.requireAuth, requireFeature("bichinho"), (req, res) => {
  const tenant = tenants.get(req.user.id);
  if (!liveOnline(tenant)) {
    return res.json({ success: false, error: "Live offline — conecte a live antes de ativar o Bichinho" });
  }
  const ok = daemonSend({ cmd: "vpet_start", tenant_id: req.user.id });
  if (!ok) return res.json({ success: false, error: "Servico Python indisponivel" });
  res.json({ success: true });
});

app.post("/api/vpet/stop", auth.requireAuth, (req, res) => {
  const ok = daemonSend({ cmd: "vpet_stop", tenant_id: req.user.id });
  if (!ok) return res.json({ success: false, error: "Servico Python indisponivel" });
  res.json({ success: true });
});

app.post("/api/vpet/assistant_mode", auth.requireAuth, (req, res) => {
  const ok = daemonSend({ cmd: "vpet_assistant_mode", tenant_id: req.user.id, enabled: !!req.body.enabled });
  if (!ok) return res.json({ success: false, error: "Servico Python indisponivel" });
  res.json({ success: true });
});

app.post("/api/vpet/battle/start", auth.requireAuth, (req, res) => {
  const tenant = tenants.get(req.user.id);
  if (!liveOnline(tenant)) {
    return res.json({ success: false, error: "Live offline — conecte a live antes de invocar o boss" });
  }
  const vs = (tenant && tenant.vpetState) || null;
  if (!vs || !vs.active) {
    return res.json({ success: false, error: "Ative o Bichinho primeiro (aba Bichinho)" });
  }
  if ((vs.level || 0) < 1) {
    return res.json({ success: false, error: "O ovo ainda não chocou — use #chocar ou envie presentes" });
  }
  const bs = (vs.battle && vs.battle.state) || "idle";
  if (bs === "fight" || bs === "countdown") {
    return res.json({ success: false, error: "Já há uma batalha em andamento" });
  }
  if ((vs.batalhas_disponiveis || 0) < 1) {
    return res.json({ success: false, error: "Nenhuma batalha na mochila — aguarde o 15 min acumular ou use !abrirportal" });
  }
  const ok = daemonSend({ cmd: "vpet_battle_start", tenant_id: req.user.id });
  if (!ok) return res.json({ success: false, error: "Servico Python indisponivel" });
  res.json({ success: true });
});

app.get("/api/vpet/state", auth.requireAuth, (req, res) => {
  const tid = req.user.id;
  const tenant = tenants.get(tid);
  let st = (tenant && tenant.vpetState) || null;
  if (!st) {
    try { st = db.getVpetState(tid); } catch {}
  }
  if (!st) {
    st = { active: false, phase: "ovo-estelar", level: 0, hunger: 100, energy: 100, xp: 0, hatch_points: 0, hatch_need: 1000, batalhas_disponiveis: 0, bag_max: 3, battle_wins: 0, anim: "idle", hatched: false, battle: { state: "idle", boss_name: "", boss_hp: 0, boss_max_hp: 0, timer: 0, next_in: 900 } };
  }
  res.json({ success: true, ...st });
});

app.post("/api/play-riddle", auth.requireAuth, (req, res) => {
  const tenantId = req.user.id;
  const tenant = tenants.get(tenantId);
  if (!tenant) {
    return res.json({ success: false, error: "Tenant nao encontrado" });
  }
  const traceId = crypto.randomUUID();
  logPalavraDebug(tenant, "riddle.play_requested", {
    trace_id: traceId,
    game_id: tenant.gameState && tenant.gameState.game_id || null,
    stage: tenant.gameState && tenant.gameState.current_riddle_stage || null,
    riddle_visible: !!(tenant.gameState && tenant.gameState.display && tenant.gameState.display.riddle_visible),
  });
  broadcastToClients(tenant.browserClients, { type: "riddle_play", trace_id: traceId });
  res.json({ success: true, trace_id: traceId });
});

// ---------------- Histórico de logs (recuperação paginada) ----------------

app.get("/api/logs", auth.requireAuth, (req, res) => {
  const user = db.getUserById(req.user.id);
  if (!user || user.status !== "active") {
    return res.status(401).json({ success: false, error: "Conta invalida" });
  }
  // Tenant/streamer SEMPRE derivado da identidade autenticada; nunca do cliente.
  const before = /^\d+$/.test(String(req.query.before || "")) ? Number(req.query.before) : undefined;
  const since = /^\d+$/.test(String(req.query.since || "")) ? Number(req.query.since) : undefined;
  const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 100, 1), db.LOG_PAGE_MAX);
  const logs = logstore.query({
    tenantId: req.user.id,
    before,
    since,
    limit,
    category: req.query.category,
    game: req.query.game,
    level: req.query.level,
    event: req.query.event,
    trace_id: req.query.trace_id,
    session_id: req.query.session_id,
    game_id: req.query.game_id,
    source: req.query.source,
    code: req.query.code,
  });
  res.json({ success: true, logs, limit, has_more: logs.length >= limit });
});

app.post("/api/game/display-action", auth.requireAuth, (req, res) => {
  const tenantId = req.user.id;
  const tenant = tenants.get(tenantId);
  if (!tenant) {
    return res.json({ success: false, error: "Tenant nao encontrado" });
  }
  const gs = tenant.gameState;
  if (!gs.display) gs.display = { riddle_visible: false, ranking_view: "live" };
  const action = String((req.body && req.body.action) || "").trim();
  const traceId = crypto.randomUUID();
  const payload = { type: "display_action", action, trace_id: traceId };
  const displayBefore = {
    riddle_visible: !!gs.display.riddle_visible,
    ranking_view: gs.display.ranking_view || "live",
  };
  logPalavraDebug(tenant, "display_action.click", {
    action: action || null,
    trace_id: traceId,
    game_id: gs.game_id || null,
    before_riddle_visible: displayBefore.riddle_visible,
    before_ranking_view: displayBefore.ranking_view,
  });

  switch (action) {
    case "show_riddle":
      gs.display.riddle_visible = true;
      break;
    case "close_riddle":
      gs.display.riddle_visible = false;
      broadcastToClients(tenant.browserClients, payload);
      broadcastToClients(tenant.logClients, payload);
      logPalavraDebug(tenant, "riddle.closed", {
        trace_id: traceId,
        game_id: gs.game_id || null,
        stage: gs.current_riddle_stage || null,
        was_visible: displayBefore.riddle_visible,
      });
      return res.json({ success: true, message: "Charada fechada no OBS.", riddle_visible: false, trace_id: traceId });
    case "change_ranking": {
      const order = ["round", "live", "weekly", "hidden"];
      const cur = gs.display.ranking_view || "live";
      const next = order[(order.indexOf(cur) + 1) % order.length] || "live";
      gs.display.ranking_view = next;
      payload.ranking_view = next;
      broadcastToClients(tenant.browserClients, payload);
      broadcastToClients(tenant.logClients, payload);
      logPalavraDebug(tenant, "ranking.view_changed", {
        trace_id: traceId,
        game_id: gs.game_id || null,
        from: cur,
        to: next,
        guess_count: Number(gs.guess_count) || 0,
      });
      return res.json({ success: true, ranking_view: next, message: "Ranking alterado para " + rankingLabel(next) + ".", trace_id: traceId });
    }
    case "show_ranking":
      gs.display.ranking_view = String((req.body && req.body.ranking_view) || "live").trim() || "live";
      payload.ranking_view = gs.display.ranking_view;
      break;
    case "hide_ranking":
      gs.display.ranking_view = "hidden";
      payload.ranking_view = "hidden";
      break;
    case "close_winner":
    case "clear_screen":
      // Reservado para futuras acoes visuais
      break;
    case "show_postgame":
      gs.display.postgame_visible = true;
      payload.postgame_visible = true;
      break;
    case "close_postgame":
      gs.display.postgame_visible = false;
      payload.postgame_visible = false;
      break;
    default:
      logPalavraDebug(tenant, "display_action.rejected", {
        trace_id: traceId,
        action: action || null,
        game_id: gs.game_id || null,
        reason: "unknown_action",
      });
      return res.json({ success: false, error: "Action desconhecida: " + action });
  }
  broadcastToClients(tenant.browserClients, payload);
  broadcastToClients(tenant.logClients, payload);
  logPalavraDebug(tenant, "display_action.applied", {
    trace_id: traceId,
    action,
    game_id: gs.game_id || null,
    riddle_visible: !!gs.display.riddle_visible,
    ranking_view: gs.display.ranking_view || "live",
    postgame_visible: !!gs.display.postgame_visible,
  });
  res.json({ success: true, ...gs.display, trace_id: traceId });
});

function rankingLabel(view) {
  const map = { round: "Ranking da Rodada", live: "Ranking da Live", weekly: "Ranking Semanal", hidden: "Oculto" };
  return map[view] || view;
}

app.post("/api/game/room-link", auth.requireAuth, (req, res) => {
  const user = db.getUserById(req.user.id);
  if (!user) {
    return res.status(401).json({ success: false, error: "Usuario nao encontrado" });
  }
  const token = auth.signToken(user, { ttl: "365d" });
  res.json({ success: true, token, room: user.room_code || "" });
});

// ---------------- Duelo 1x1 ----------------

const dueloUpload = multer({
  storage: multer.diskStorage({
    destination: (req, file, cb) => {
      const dir = path.join(__dirname, "public", "duelo-audio", String(req.user.id));
      fs.mkdirSync(dir, { recursive: true });
      cb(null, dir);
    },
    filename: (req, file, cb) => {
      const base = (req.body && req.body.gift_id) || "duelo";
      const safe = String(base).replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 40) || "duelo";
      const ext = (path.extname(file.originalname) || ".mp3").toLowerCase();
      cb(null, `${safe}-${Date.now()}${ext}`);
    },
  }),
  limits: { fileSize: 8 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    const name = file.originalname || "";
    cb(null, /\.(mp3|wav|ogg|m4a|aac|flac|webm|mp4|opus)$/i.test(name));
  },
});

function normalizeDueloGifts(raw) {
  if (!Array.isArray(raw)) return [];
  return raw.map((g) => {
    const t = String((g && g.type) || "").toLowerCase();
    const type = (t === "escudo" || t === "shield") ? "escudo" : ((t === "apoio" || t === "support" || t === "vote") ? "apoio" : "golpe");
    const base = {
      type,
      gift_id: String((g && g.gift_id) || "").trim(),
      name: String((g && g.name) || "").trim(),
      character: ["flavio", "lula"].includes(g && g.character) ? g.character : "flavio",
      audio: String((g && g.audio) || ""),
      active: (g && g.active) !== false,
    };
    if (type === "escudo") {
      base.shield = Math.max(0, parseInt((g && g.shield) || 0, 10) || 0);
    } else if (type === "golpe") {
      base.action = ["punch", "kick", "uppercut"].includes(g && g.action) ? g.action : "punch";
      base.damage = Math.max(0, parseInt((g && g.damage) || 0, 10) || 0);
    }
    return base;
  }).filter((g) => g.gift_id || g.name);
}

function dueloInitialState(cfg) {
  const s = normalizeDueloSettings(cfg && cfg.settings);
  return {
    type: "duelo_state",
    mode: s.mode,
    hp: { flavio: s.hp_start, lula: s.hp_start },
    shield: { flavio: s.shield_start, lula: s.shield_start },
    votes: { flavio: 0, lula: 0 },
    debate_wins: { flavio: 0, lula: 0 },
    hp_max: s.hp_max,
    shield_max: s.shield_max,
    vote_target: s.vote_target,
    winner: null,
    roundActive: true,
    final: false,
    active: !!(cfg && cfg.active),
  };
}

function dueloGiftsPayload(gifts) {
  let map = {};
  try { map = JSON.parse(fs.readFileSync(GIFT_IMAGE_MAP_PATH, "utf-8")) || {}; } catch {}
  let price = {};
  try { (JSON.parse(fs.readFileSync(GIFT_TAGS_PATH, "utf-8")) || []).forEach((g) => { if (g && g.name) price[g.name] = g.diamond_count; }); } catch {}
  return (Array.isArray(gifts) ? gifts : []).map((g) => {
    const out = Object.assign({}, g);
    out.image = (g && g.name && map[g.name]) ? `/gift-images/${map[g.name]}` : "";
    out.diamond_count = (g && g.name && price[g.name] != null) ? price[g.name] : 0;
    return out;
  });
}

function dueloClientSettings(userId, settings) {
  const s = Object.assign({}, settings || {});
  if (s.music && Array.isArray(s.music.files)) {
    s.music = Object.assign({}, s.music, { base: `/duelo-audio/${userId}` });
  }
  if (s.supporters && typeof s.supporters === "object") {
    let map = {};
    try { map = JSON.parse(fs.readFileSync(GIFT_IMAGE_MAP_PATH, "utf-8")) || {}; } catch {}
    const out = {};
    for (const k of Object.keys(s.supporters)) {
      const v = s.supporters[k];
      if (!v || typeof v !== "object") { out[k] = v; continue; }
      out[k] = Object.assign({}, v, {
        image: (v.gift_name && map[v.gift_name]) ? `/gift-images/${map[v.gift_name]}` : "",
      });
    }
    s.supporters = out;
  }
  if (s.main_gifts && typeof s.main_gifts === "object") {
    let map = {};
    let tags = {};
    try { map = JSON.parse(fs.readFileSync(GIFT_IMAGE_MAP_PATH, "utf-8")) || {}; } catch {}
    try { readGiftTags().forEach((g) => { if (g && g.name) tags[g.name] = Number(g.diamond_count) || 0; }); } catch {}
    const out = {};
    for (const side of Object.keys(s.main_gifts)) {
      const v = s.main_gifts[side];
      out[side] = (v && typeof v === "object") ? Object.assign({}, v, {
        image: (v.gift_name && map[v.gift_name]) ? `/gift-images/${map[v.gift_name]}` : "",
        value: (v.gift_name && tags[v.gift_name]) ? tags[v.gift_name] : 0,
      }) : v;
    }
    s.main_gifts = out;
  }
  if (s.extra_gifts && typeof s.extra_gifts === "object") {
    let map = {};
    let tags = {};
    try { map = JSON.parse(fs.readFileSync(GIFT_IMAGE_MAP_PATH, "utf-8")) || {}; } catch {}
    try { readGiftTags().forEach((g) => { if (g && g.name) tags[g.name] = Number(g.diamond_count) || 0; }); } catch {}
    const out = {};
    for (const side of Object.keys(s.extra_gifts)) {
      const arr = Array.isArray(s.extra_gifts[side]) ? s.extra_gifts[side] : [];
      out[side] = arr.map((v) => (v && typeof v === "object") ? Object.assign({}, v, {
        image: (v.gift_name && map[v.gift_name]) ? `/gift-images/${map[v.gift_name]}` : "",
        value: (v.gift_name && tags[v.gift_name]) ? tags[v.gift_name] : 0,
      }) : v);
    }
    s.extra_gifts = out;
  }
  if (s.special_attacks && typeof s.special_attacks === "object") {
    let map = {};
    try { map = JSON.parse(fs.readFileSync(GIFT_IMAGE_MAP_PATH, "utf-8")) || {}; } catch {}
    const saOut = {};
    for (const k of Object.keys(s.special_attacks)) {
      const v = s.special_attacks[k];
      if (!v || typeof v !== "object") { saOut[k] = v; continue; }
      saOut[k] = Object.assign({}, v, {
        image: (v.gift_name && map[v.gift_name]) ? `/gift-images/${map[v.gift_name]}` : "",
      });
    }
    s.special_attacks = saOut;
  }
  return s;
}

function normalizeDueloSettings(raw) {
  const out = {
    mode: (raw && raw.mode === "votes") ? "votes" : "hp",
    hp_start: 100,
    hp_max: 100,
    shield_start: 100,
    shield_max: 200,
    dmg_punch: 10,
    dmg_kick: 15,
    dmg_uppercut: 20,
    reset_delay_s: 6,
    match_restart_delay_s: 8,
    vote_target: 0,
    layout: {},
    sfx_volume: 92,
    music: { files: [], volume: 50, enabled: false, default_file: "mixkit-karma-1183.mp3" },
    scene: "brasilia",
    idle: { enabled: true, enter_after: 10, interval: 7 },
    supporters: {},
    game_mode: "hp",
    round_time_s: 180,
    round_result_delay_s: 8,
    kick_combo_min: 5,
    uppercut_combo_min: 20,
    main_gifts: {},
    extra_gifts: {},
  };
  if (raw && typeof raw === "object") {
    const n = (v) => { const x = parseInt(v, 10); return Number.isFinite(x) ? x : null; };
    const hn = n(raw.hp_start);
    const hx = n(raw.hp_max);
    out.hp_max = hx !== null ? Math.max(1, Math.min(10000, hx)) : 100;
    out.hp_start = hn !== null ? Math.max(1, Math.min(out.hp_max, hn)) : Math.min(out.hp_max, 100);
    const ss = n(raw.shield_start);
    const sm = n(raw.shield_max);
    out.shield_max = sm !== null ? Math.max(0, Math.min(100000, sm)) : 200;
    out.shield_start = ss !== null ? Math.max(0, Math.min(out.shield_max, ss)) : Math.min(out.shield_max, 100);
    for (const k of ["dmg_punch", "dmg_kick", "dmg_uppercut"]) {
      const d = n(raw[k]);
      if (d !== null) out[k] = Math.max(1, Math.min(10000, d));
    }
    const rd = n(raw.reset_delay_s); if (rd !== null) out.reset_delay_s = Math.max(1, Math.min(300, rd));
    const mrd = n(raw.match_restart_delay_s); if (mrd !== null) out.match_restart_delay_s = Math.max(2, Math.min(120, mrd));
    const vtRaw = raw.vote_target != null ? raw.vote_target : raw.max_votes;
    const vt = n(vtRaw);
    out.vote_target = (vt !== null && vt > 0) ? Math.max(1, Math.min(100000000, vt)) : 0;
    const sv = n(raw.sfx_volume);
    out.sfx_volume = (sv !== null) ? Math.max(0, Math.min(100, sv)) : 92;
    const safeName = (v) => String((v == null ? "" : v)).trim().replace(/[^a-zA-Z0-9._-]/g, "");
    const mf = (raw.music && Array.isArray(raw.music.files)) ? raw.music.files.map(safeName).filter(Boolean).slice(0, 20) : [];
    const mv = n(raw.music && raw.music.volume);
    out.music = { files: mf, volume: (mv !== null) ? Math.max(0, Math.min(100, mv)) : 50, enabled: !!(raw.music && raw.music.enabled), default_file: safeName((raw.music && raw.music.default_file) || "mixkit-karma-1183.mp3") || "mixkit-karma-1183.mp3" };
    const sc = String(raw.scene || "").trim().toLowerCase();
    out.scene = ["brasilia", "sao-paulo", "rio-de-janeiro", "salvador", "tribunal", "festa-da-picanha", "pantano", "sala-de-controle-global", "usinas-aeolicas"].includes(sc) ? sc : "brasilia";
    const idr = (raw.idle && typeof raw.idle === "object") ? raw.idle : {};
    out.idle = {
      enabled: idr.enabled !== false,
      enter_after: (n(idr.enter_after) !== null) ? Math.max(3, Math.min(120, n(idr.enter_after))) : 10,
      interval: (n(idr.interval) !== null) ? Math.max(3, Math.min(60, n(idr.interval))) : 7,
    };
    const SUPPORT_KEYS = { nikolas: "flavio", "lucas-pavanato": "flavio", "ana-elisa": "lula", "erika-hilton": "lula" };
    out.supporters = {};
    if (raw.supporters && typeof raw.supporters === "object") {
      for (const key of Object.keys(SUPPORT_KEYS)) {
        const s = (raw.supporters[key] && typeof raw.supporters[key] === "object") ? raw.supporters[key] : {};
        out.supporters[key] = {
          enabled: s.enabled !== false,
          side: (s.side === "lula" || s.side === "flavio") ? s.side : SUPPORT_KEYS[key],
          gift_id: String(s.gift_id || "").trim().slice(0, 40),
          gift_name: String(s.gift_name || "").trim().slice(0, 80),
          damage: (n(s.damage) !== null) ? Math.max(1, Math.min(10000, n(s.damage))) : 30,
          audio: String(s.audio || "").trim().replace(/[^a-zA-Z0-9._-]/g, "").slice(0, 80),
        };
      }
    }
    const gm = String(raw.game_mode || "").trim().toLowerCase();
    out.game_mode = gm === "timed" ? "timed" : (gm === "hp_new" ? "hp_new" : "hp");
    const nt = (v, lo, hi, fb) => { const x = Number(v); return Number.isFinite(x) ? Math.max(lo, Math.min(hi, x)) : fb; };
    out.round_time_s = nt(raw.round_time_s, 15, 3600, 180);
    out.round_result_delay_s = nt(raw.round_result_delay_s, 2, 120, 8);
    out.kick_combo_min = nt(raw.kick_combo_min, 2, 100, 5);
    out.uppercut_combo_min = nt(raw.uppercut_combo_min, 3, 1000, 20);
    out.damage_multiplier = nt(raw.damage_multiplier, 0.1, 100, 1);
    out.tap_target = nt(raw.tap_target, 10, 10000, 500);
    out.tap_damage = nt(raw.tap_damage, 1, 10000, 100);
    const rawSpec = (raw.special_attacks && typeof raw.special_attacks === "object") ? raw.special_attacks : {};
    out.special_attacks = {};
    for (const key of Object.keys(rawSpec)) {
      if (!/^[a-z0-9_]+$/.test(key)) continue;
      const s = rawSpec[key];
      if (!s || typeof s !== "object") { out.special_attacks[key] = {}; continue; }
      out.special_attacks[key] = {
        side: (s.side === "flavio" || s.side === "lula") ? s.side : "flavio",
        gift_id: String(s.gift_id || "").trim().slice(0, 40),
        gift_name: String(s.gift_name || "").trim().slice(0, 80),
        damage: nt(s.damage, 0, 100000, 0),
        sequence: String(s.sequence || "").replace(/[^a-zA-Z0-9_]/g, "").slice(0, 60),
        audio: String(s.audio || "").trim().replace(/[^a-zA-Z0-9._-]/g, "").slice(0, 80),
        enabled: s.enabled !== false,
      };
    }
    const mkGift = (o, o2) => ({
      gift_id: String((o && o.gift_id) || (o2 && o2.gift_id) || "").trim().slice(0, 40),
      gift_name: String((o && o.gift_name) || (o2 && o.gift_name) || "").trim().slice(0, 80),
    });
    out.main_gifts = {
      flavio: mkGift(raw.main_gifts && raw.main_gifts.flavio),
      lula: mkGift(raw.main_gifts && raw.main_gifts.lula),
    };
    const mkExtra = (arr) => (Array.isArray(arr) ? arr : []).slice(0, 20).map((x) => ({
      gift_id: String((x && x.gift_id) || "").trim().slice(0, 40),
      gift_name: String((x && x.gift_name) || "").trim().slice(0, 80),
      enabled: !!(x && x.enabled !== false),
      action: /^[a-z_]+$/.test(String((x && x.action) || "")) ? String(x.action) : "vote_only",
    })).filter((x) => x.gift_id || x.gift_name);
    out.extra_gifts = {
      flavio: mkExtra(raw.extra_gifts && raw.extra_gifts.flavio),
      lula: mkExtra(raw.extra_gifts && raw.extra_gifts.lula),
    };
    if (raw.layout && typeof raw.layout === "object") {
      const c = (o, name, def) => {
        const src = (o && o[name] && typeof o[name] === "object") ? o[name] : {};
        const num = (v, lo, hi, fb) => { const x = Number(v); return Number.isFinite(x) ? Math.max(lo, Math.min(hi, x)) : fb; };
        return {
          x: num(src.x, 0, 100, def.x),
          y: num(src.y, 0, 100, def.y),
          scale: num(src.scale, 0.2, 2, def.scale),
        };
      };
      const d = { score: { x: 50, y: 5, scale: 1 }, flavioHud: { x: 2, y: 14, scale: 1 }, lulaHud: { x: 98, y: 14, scale: 1 }, flavioGifts: { x: 2, y: 32, scale: 1 }, lulaGifts: { x: 98, y: 32, scale: 1 } };
      out.layout = {};
      for (const k of Object.keys(d)) out.layout[k] = c(raw.layout, k, d[k]);
      const f = (raw.layout.fighters && typeof raw.layout.fighters === "object") ? raw.layout.fighters : {};
      const fn = (v, lo, hi, fb) => { const x = Number(v); return Number.isFinite(x) ? Math.max(lo, Math.min(hi, x)) : fb; };
      out.layout.fighters = { y: fn(f.y, 0, 100, 20), scale: fn(f.scale, 0.2, 2, 0.9), gap: fn(f.gap, 0, 30, 9) };
    }
  }
  return out;
}

corda.register(app, { db, auth, requireFeature, getTenant, daemonSend, liveOnline, broadcastToClients });

app.get("/api/duelo/config", auth.requireAuth, requireFeature("duelo"), (req, res) => {
  const cfg = db.getDueloConfig(req.user.id);
  res.json({ success: true, gifts: dueloGiftsPayload(cfg.gifts), active: cfg.active, settings: dueloClientSettings(req.user.id, cfg.settings) });
});

app.post("/api/duelo/config", auth.requireAuth, requireFeature("duelo"), (req, res) => {
  const gifts = normalizeDueloGifts(req.body && req.body.gifts);
  const settings = normalizeDueloSettings(req.body && req.body.settings);
  const active = !!(req.body && req.body.active);
  const cfg = db.saveDueloConfig(req.user.id, { gifts, active, settings });
  daemonSend({ cmd: "duelo_config", tenant_id: req.user.id, gifts, settings });
  broadcastToClients(getTenant(req.user.id).browserClients, { type: "duelo_gifts", gifts: dueloGiftsPayload(gifts) });
  broadcastToClients(getTenant(req.user.id).browserClients, { type: "duelo_layout", layout: settings.layout || {} });
  broadcastToClients(getTenant(req.user.id).browserClients, { type: "duelo_settings", settings: dueloClientSettings(req.user.id, settings) });
  res.json({ success: true, gifts: dueloGiftsPayload(cfg.gifts), active: cfg.active, settings: dueloClientSettings(req.user.id, cfg.settings) });
});

app.get("/api/duelo/state", auth.requireAuth, requireFeature("duelo"), (req, res) => {
  const cfg = db.getDueloConfig(req.user.id);
  res.json({ success: true, gifts: dueloGiftsPayload(cfg.gifts), active: cfg.active, settings: dueloClientSettings(req.user.id, cfg.settings) });
});

app.post("/api/duelo/start", auth.requireAuth, requireFeature("duelo"), (req, res) => {
  const tenant = getTenant(req.user.id);
  if (!liveOnline(tenant)) {
    return res.json({ success: false, error: "Live offline — conecte a live antes de iniciar o Duelo" });
  }
  const bodyGifts = Array.isArray(req.body && req.body.gifts) ? normalizeDueloGifts(req.body.gifts) : null;
  const bodySettings = (req.body && req.body.settings && typeof req.body.settings === "object") ? normalizeDueloSettings(req.body.settings) : null;
  const cfg = db.getDueloConfig(req.user.id);
  const gifts = bodyGifts || cfg.gifts || [];
  const settings = bodySettings || normalizeDueloSettings(cfg.settings);
  db.saveDueloConfig(req.user.id, { gifts, active: true, settings });
  const ok = daemonSend({ cmd: "duelo_start", tenant_id: req.user.id, gifts, settings });
  if (!ok) return res.json({ success: false, error: "Servico Python indisponivel" });
  res.json({ success: true, active: true });
});

app.post("/api/duelo/stop", auth.requireAuth, requireFeature("duelo"), (req, res) => {
  const ok = daemonSend({ cmd: "duelo_stop", tenant_id: req.user.id });
  const cfg = db.getDueloConfig(req.user.id);
  db.saveDueloConfig(req.user.id, { gifts: cfg.gifts, active: false, settings: cfg.settings });
  if (!ok) return res.json({ success: false, error: "Servico Python indisponivel" });
  res.json({ success: true, active: false });
});

app.post("/api/duelo/reset-round", auth.requireAuth, requireFeature("duelo"), (req, res) => {
  daemonSend({ cmd: "duelo_reset_round", tenant_id: req.user.id });
  res.json({ success: true });
});

app.post("/api/duelo/new-match", auth.requireAuth, requireFeature("duelo"), (req, res) => {
  daemonSend({ cmd: "duelo_new_match", tenant_id: req.user.id });
  res.json({ success: true });
});

app.post("/api/duelo/test", auth.requireAuth, requireFeature("duelo"), (req, res) => {
  const tenant = getTenant(req.user.id);
  const supporter = req.body && req.body.supporter;
  const special = req.body && req.body.special;
  const SUPPORT_KEYS = { nikolas: "flavio", "lucas-pavanato": "flavio", "ana-elisa": "lula", "erika-hilton": "lula" };
  const tCfgTest = db.getDueloConfig(req.user.id);
  const spAudioOf = (key) => String((tCfgTest.settings && tCfgTest.settings.special_attacks && tCfgTest.settings.special_attacks[key] && tCfgTest.settings.special_attacks[key].audio) || "").trim().replace(/[^a-zA-Z0-9._-]/g, "");
  if (special === "virou_jacare") {
    const aJac = spAudioOf("virou_jacare");
    broadcastToClients(tenant.browserClients, {
      type: "duelo_special",
      isTest: true,
      key: "virou_jacare",
      side: "flavio",
      defender: "lula",
      damage: 0,
      absorbed: 0,
      hp_damage: 0,
      sequence: "bolsonaro_jacare",
      audio_url: aJac ? `/duelo-audio/${req.user.id}/${aJac}` : "",
      user: "streamer",
      nickname: "Streamer",
    });
    return res.json({ success: true });
  }
  if (special === "chuva_picanha") {
    const aPica = spAudioOf("chuva_picanha");
    broadcastToClients(tenant.browserClients, {
      type: "duelo_special",
      isTest: true,
      key: "chuva_picanha",
      side: "lula",
      defender: "flavio",
      damage: 0,
      absorbed: 0,
      hp_damage: 0,
      sequence: "chuva_picanha",
      audio_url: aPica ? `/duelo-audio/${req.user.id}/${aPica}` : "",
      user: "streamer",
      nickname: "Streamer",
    });
    return res.json({ success: true });
  }
  if (supporter && SUPPORT_KEYS[supporter]) {
    const side = SUPPORT_KEYS[supporter];
    const tCfg = db.getDueloConfig(req.user.id);
    const supCfg = (tCfg.settings && tCfg.settings.supporters && tCfg.settings.supporters[supporter]) || {};
    const supAudio = String(supCfg.audio || "").trim().replace(/[^a-zA-Z0-9._-]/g, "");
    broadcastToClients(tenant.browserClients, {
      type: "duelo_support_attack",
      isTest: true,
      supporter,
      side,
      target: side === "flavio" ? "lula" : "flavio",
      damage: 0,
      combo: 1,
      final_damage: 0,
      absorbed: 0,
      hp_damage: 0,
      added_votes: 0,
      audio_url: supAudio ? `/duelo-audio/${req.user.id}/${supAudio}` : "",
      gift_id: "",
      gift_name: "",
      user: "streamer",
      nickname: "Streamer",
    });
    return res.json({ success: true });
  }
  const attacker = ["flavio", "lula"].includes(req.body && req.body.attacker) ? req.body.attacker : "flavio";
  const action = ["punch", "kick", "uppercut", "lowKick", "pulo"].includes(req.body && req.body.action) ? req.body.action : "punch";
  const combo = Math.max(1, parseInt((req.body && req.body.combo) || 1, 10) || 1);
  const cfg = db.getDueloConfig(req.user.id);
  const gift = (cfg.gifts || []).find((g) => g.character === attacker && g.action === action);
  let audio = (gift && gift.audio) ? String(gift.audio) : "";
  const DEFAULT_ACTION_AUDIO = { punch: "/duelo-audio/_system/soco-novo.mp3", kick: "/duelo-audio/_system/chute-novo.mp3", uppercut: "/duelo-audio/_system/levantada-novo.mp3", lowKick: "/duelo-audio/_system/chute-novo.mp3" };
  // Teste é SOMENTE visual: isTest true faz a arena ignorar as travas de winner/roundActive,
  // sem alterar HP, escudo, votos, winner ou roundActive (não passa pelo motor).
  broadcastToClients(tenant.browserClients, {
    type: "duelo_attack",
    isTest: true,
    attacker,
    action,
    combo,
    audio_url: audio ? `/duelo-audio/${req.user.id}/${audio}` : (DEFAULT_ACTION_AUDIO[action] || ""),
    gift: gift ? gift.name : "",
    user: "streamer",
    nickname: "Streamer",
  });
  res.json({ success: true });
});

app.post("/api/duelo/audio", auth.requireAuth, requireFeature("duelo"), (req, res) => {
  dueloUpload.single("file")(req, res, (err) => {
    if (err) {
      const msg = err && err.code === "LIMIT_FILE_SIZE"
        ? "Arquivo muito grande (máximo 8MB)"
        : ("Erro no upload: " + ((err && err.message) || "desconhecido"));
      return res.status(413).json({ success: false, error: msg });
    }
    if (!req.file) return res.status(400).json({ success: false, error: "Arquivo de audio obrigatorio (mp3/wav/ogg/m4a)" });
    res.json({ success: true, filename: req.file.filename, url: `/duelo-audio/${req.user.id}/${req.file.filename}` });
  });
});

function startTenantLive(user, { automatic = false, reason = "manual" } = {}) {
  const tenant = getTenant(user.id);
  const trace_id = crypto.randomUUID();
  if (!user.tiktok_username) {
    logStructuredEvent(tenant, { category: "notice", level: "warning", event: automatic ? "connection.auto_resume.rejected" : "connection.start.rejected",
      trace_id, code: "TIKTOK_USERNAME_MISSING", message: "Conexão não iniciada: usuário TikTok não configurado." });
    return { success: false, permanent: true, error: "Defina o usuário do TikTok no painel.", trace_id };
  }
  const engine = user.tiktok_engine || "tiktoklive";
  if (engine === "tiktools" && !user.tiktools_api_key) {
    logStructuredEvent(tenant, { category: "notice", level: "warning", event: automatic ? "connection.auto_resume.rejected" : "connection.start.rejected",
      trace_id, code: "TIKTOOLS_KEY_MISSING", message: "Conexão não iniciada: credencial do motor TikTools ausente." });
    return { success: false, permanent: true, error: "Defina a API key do Tik.Tools no painel.", trace_id };
  }
  logStructuredEvent(tenant, { category: "connection", level: "info",
    event: automatic ? "connection.auto_resume.requested" : "connection.start.requested",
    trace_id, message: automatic ? "Retomada automática da conexão com a live solicitada." : "Solicitação de conexão com a live recebida.",
    details: { engine, reason } });
  // Duplo clique/outra aba não deve abrir uma segunda sessão igual.
  if (tenant.sessionStarted && tenant.activeDaemonSessionId &&
      tenant.activeLiveUsername === user.tiktok_username && tenant.activeLiveEngine === engine) {
    logStructuredEvent(tenant, { category: "connection", level: "info", event: automatic ? "connection.auto_resume.already_running" : "connection.start.already_running",
      trace_id, message: "A conexão solicitada já está ativa." });
    return { success: true, already_running: true, message: "Monitoramento da live já ativo", trace_id };
  }
  const hadResumeIntent = db.hasActiveLiveConnection(user.id);
  const previousSession = {
    sessionStarted: tenant.sessionStarted,
    activeDaemonSessionId: tenant.activeDaemonSessionId,
    activeLiveUsername: tenant.activeLiveUsername,
    activeLiveEngine: tenant.activeLiveEngine,
    autoResumeSessionId: tenant.autoResumeSessionId,
    autoResumeExpectedRoomId: tenant.autoResumeExpectedRoomId,
  };
  const session_id = crypto.randomUUID();
  // Ativa a geração ANTES de enviar start: qualquer mensagem atrasada da geração
  // anterior passa a ser ignorada pelo guard em handleDaemonMessage.
  tenant.activeDaemonSessionId = session_id;
  tenant.activeLiveUsername = user.tiktok_username;
  tenant.activeLiveEngine = engine;
  tenant.autoResumeSessionId = automatic ? session_id : null;
  tenant.autoResumeExpectedRoomId = automatic ? String(tenant.currentRoomId || tenant.currentStatus?.room_id || "") : null;
  tenant.sessionStarted = true;
  db.saveActiveLiveConnection(user.id);
  const ok = daemonSend({
    cmd: "start",
    tenant_id: user.id,
    session_id,
    trace_id,
    username: user.tiktok_username,
    api_key: user.tiktools_api_key,
    settings: readTenantSettings(user.id),
    engine,
    tres_gifts: db.getTresGiftConfig(user.id),
    caca_config: db.getCacaConfig(user.id),
    game_recovery: (() => {
      const checkpoint = tenant.gameRecoveryCheckpoint;
      const roomId = String(tenant.currentRoomId || (tenant.currentStatus && tenant.currentStatus.room_id) || "");
      return checkpoint && tenant.gameState.active && !tenant.gameState.finished &&
        checkpoint.game_id === tenant.gameState.game_id && checkpoint.room_id && checkpoint.room_id === roomId
        ? { ...checkpoint, current_riddle: tenant.gameState.current_riddle || null } : null;
    })(),
  });
  if (!ok) {
    Object.assign(tenant, previousSession);
    if (!automatic && !hadResumeIntent) db.clearActiveLiveConnection(user.id);
    logStructuredEvent(tenant, { category: "error", level: "error", event: automatic ? "connection.auto_resume.failed" : "connection.start.failed",
      trace_id, code: "DAEMON_UNAVAILABLE", message: "Serviço Python indisponível para iniciar a conexão." });
    return { success: false, permanent: false, error: "Serviço Python indisponível", trace_id };
  }
  broadcastStatus(tenant, { state: automatic ? "reconnecting" : "connecting", user: user.tiktok_username,
    room_id: tenant.currentRoomId || "" });
  logStructuredEvent(tenant, { category: "connection", level: "info",
    event: automatic ? "connection.auto_resume.queued" : "connection.start.queued",
    trace_id, session_id, message: automatic ? "Comando de retomada enviado ao daemon." : "Comando de conexão enviado ao daemon.",
    details: { engine, reason } });
  // Ao iniciar a live, a ÁREA do Duelo fica DESATIVADA por padrão;
  // só entra quando o operador clicar em "Ativar Área".
  if (!automatic) dueloForceStop(user.id);
  return { success: true, message: automatic ? "Retomada automática iniciada" : "Conexão iniciada", trace_id };
}

app.post("/start-game", auth.requireAuth, requireFeature("connect"), (req, res) => {
  const user = db.getUserById(req.user.id);
  if (!user) return res.status(401).json({ success: false, error: "Usuário não encontrado" });
  res.json(startTenantLive(user));
});

app.post("/stop-game", auth.requireAuth, (req, res) => {
  const tenant = getTenant(req.user.id);
  const session_id = tenant.activeDaemonSessionId;
  const trace_id = crypto.randomUUID();
  const hadResumeIntent = db.hasActiveLiveConnection(req.user.id);
  // Uma solicitação explícita do streamer cancela a retomada persistida mesmo
  // quando o daemon está indisponível ou ainda inicializando.
  db.clearActiveLiveConnection(req.user.id);
  logStructuredEvent(tenant, { category: "connection", level: "info", event: "connection.stop.requested",
    trace_id, session_id, message: "Solicitação para desconectar a live recebida." });
  const ok = daemonSend({ cmd: "stop", tenant_id: req.user.id, session_id, trace_id });
  if (!ok) {
    if (hadResumeIntent) {
      tenant.sessionStarted = false;
      tenant.activeDaemonSessionId = null;
      tenant.activeLiveUsername = null;
      tenant.activeLiveEngine = null;
      tenant.autoResumeSessionId = null;
      tenant.autoResumeExpectedRoomId = null;
      broadcastStatus(tenant, { state: "offline", user: tenant.currentStatus?.user || "" }, { daemonUnavailable: true });
      logStructuredEvent(tenant, { category: "connection", level: "info", event: "connection.auto_resume.cancelled",
        trace_id, code: "STREAMER_REQUESTED_DISCONNECT",
        message: "Retomada automática cancelada por solicitação do streamer." });
      return res.json({ success: true, message: "Reconexão automática cancelada", trace_id });
    }
    logStructuredEvent(tenant, { category: "error", level: "error", event: "connection.stop.failed",
      trace_id, session_id, code: "DAEMON_UNAVAILABLE", message: "Serviço Python indisponível para desconectar." });
    return res.json({ success: false, error: "Servico Python indisponivel", trace_id });
  }
  // Invalidar já a geração para rejeitar eventos tardios após desconexão manual.
  tenant.sessionStarted = false;
  tenant.activeDaemonSessionId = null;
  tenant.activeLiveUsername = null;
  tenant.activeLiveEngine = null;
  tenant.autoResumeSessionId = null;
  tenant.autoResumeExpectedRoomId = null;
  broadcastStatus(tenant, { state: "offline", user: tenant.currentStatus?.user || "" });
  logStructuredEvent(tenant, { category: "connection", level: "info", event: "connection.stop.queued",
    trace_id, session_id, message: "Comando de desconexão enviado ao daemon." });
  dueloForceStop(req.user.id); // desconectar live também desativa a Área do Duelo
  res.json({ success: true, message: "Jogo encerrado", trace_id });
});

function dueloForceStop(userId) {
  daemonSend({ cmd: "corda_stop", tenant_id: userId });
  const cordaTenant = getTenant(userId);
  cordaTenant.cordaState = corda.initial(db.getCordaConfig(userId));
  broadcastToClients(cordaTenant.browserClients, cordaTenant.cordaState);
  const cfg = db.getDueloConfig(userId);
  daemonSend({ cmd: "duelo_stop", tenant_id: userId });
  const saved = db.saveDueloConfig(userId, { gifts: cfg.gifts || [], active: false, settings: cfg.settings || {} });
  const st = Object.assign({ type: "duelo_state" }, dueloInitialState(Object.assign({}, saved, { active: false })));
  const tenant = getTenant(userId);
  tenant.dueloState = st;
  broadcastToClients(tenant.browserClients, st);
  broadcastToClients(tenant.logClients, st);
}

// ---------------- WebSocket ----------------

wss.on("connection", (ws, req) => {
  const parsed = new URL(req.url, `http://localhost:${HTTP_PORT}`);
  const pathname = parsed.pathname;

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

