const Database = require("better-sqlite3");
const path = require("path");
const crypto = require("crypto");
const fs = require("fs");

const DB_PATH = process.env.DB_PATH || path.join(__dirname, "data.db");
const db = new Database(DB_PATH);
db.pragma("journal_mode = WAL");
db.pragma("busy_timeout = 5000");

const overlaysLayoutDb = require("./db/overlays-layout")(db);
const monitorDb = require("./db/monitor")(db);
const supportDb = require("./db/support")(db);
const logsInteractionsLevelsDb = require("./db/logs-interactions-levels")(db);
const wordCatalogGiftsDb = require("./db/word-catalog-gifts")({ db, normalizeCatalogWord });
const gamesStateDb = require("./db/games-state")(db);
const soundLibraryDb = require("./db/sound-library")(db);
const publicOverlaysDb = require("./db/public-overlays")(db);
const diamondTreeDb = require("./db/diamond-tree")(db);
const liveLeagueOverlayDb = require("./db/live-league-overlay")(db);
const giftGalleryDb = require("./db/gift-gallery")(db);

const DEFAULT_SETTINGS = {
  apenas_seguidores: false,
  apenas_heart_me: false,
  pct_dica: 70,
  pct_charada: 30,
  tts_rate: 1.0,
  tts_volume: 1.0,
  tts_voice: "",
  chat_narr_enabled: false,
  chat_narr_mode: "all",
  chat_narr_char: "#",
  chat_narr_voice_strategy: "expressive",
  chat_narr_expressive_mode: "all",
  chat_narr_expressive_prefix: "!",
  command_prefix: "#",
  auto_round: false,
  auto_round_pause: 20,
  riddle_auto_narrate: true,
  tap_meta: 1000,
  boss_mode: true,
};

try {
  db.exec("ALTER TABLE tenant_gift_config ADD COLUMN sound_alerts TEXT DEFAULT '{}'");
} catch {}
try {
  db.exec("ALTER TABLE tenant_gift_config ADD COLUMN size_gift TEXT DEFAULT ''");
} catch {}
try {
  db.exec("ALTER TABLE tenant_gift_config ADD COLUMN letter_gift TEXT DEFAULT ''");
} catch {}
try {
  db.exec("ALTER TABLE tenant_gift_config ADD COLUMN tres_gifts TEXT DEFAULT '{}'");
} catch {}
try {
  db.exec("ALTER TABLE tenant_gift_config ADD COLUMN action_gifter_min_level INTEGER DEFAULT 30");
} catch {}
try {
  db.exec("ALTER TABLE games ADD COLUMN room_id TEXT DEFAULT ''");
} catch {}
for (const col of [
  "subscription_id TEXT DEFAULT ''",
  "subscription_status TEXT DEFAULT 'active'",
  "plan_expires_at TEXT",
]) {
  try { db.exec(`ALTER TABLE users ADD COLUMN ${col}`); } catch {}
}
try {
  db.exec("ALTER TABLE users ADD COLUMN features TEXT DEFAULT '{}'");
} catch {}
try {
  db.exec("ALTER TABLE tenant_settings ADD COLUMN command_prefix TEXT DEFAULT '#'");
} catch {}
try {
  db.exec("ALTER TABLE tenant_settings ADD COLUMN chat_narr_char TEXT DEFAULT '#'");
} catch {}
try { db.exec("ALTER TABLE tenant_settings ADD COLUMN chat_narr_expressive_mode TEXT DEFAULT 'all'"); } catch {}
try { db.exec("ALTER TABLE tenant_settings ADD COLUMN chat_narr_expressive_prefix TEXT DEFAULT '!'"); } catch {}
try { db.exec("ALTER TABLE tenant_settings ADD COLUMN chat_narr_voice_strategy TEXT DEFAULT 'expressive'"); } catch {}
try {
  db.exec("ALTER TABLE tenant_settings ADD COLUMN auto_round INTEGER DEFAULT 0");
} catch {}
try {
  db.exec("ALTER TABLE tenant_settings ADD COLUMN auto_round_pause INTEGER DEFAULT 20");
} catch {}
try {
  db.exec("ALTER TABLE tenant_settings ADD COLUMN tap_meta INTEGER DEFAULT 1000");
} catch {}
try {
  db.exec("ALTER TABLE tenant_settings ADD COLUMN riddle_auto_narrate INTEGER DEFAULT 1");
} catch {}
try {
  db.exec("ALTER TABLE tenant_settings ADD COLUMN tts_volume REAL DEFAULT 1.0");
} catch {}
try {
  db.exec("ALTER TABLE tenant_settings ADD COLUMN boss_mode INTEGER DEFAULT 1");
} catch {}
try {
  db.exec("ALTER TABLE tenant_settings ADD COLUMN likes_overlay_layout TEXT DEFAULT '{\"x\":0,\"y\":0,\"scale\":1,\"count\":5}'");
} catch {}
try {
  db.exec("ALTER TABLE tenant_settings ADD COLUMN likes_overlay_v2_layout TEXT DEFAULT '{\"x\":0,\"y\":0,\"scale\":1,\"count\":5}'");
} catch {}
try {
  db.exec("ALTER TABLE tenant_settings ADD COLUMN presenter_level_overlay_layout TEXT DEFAULT '{\"x\":50,\"y\":50,\"scale\":1}'");
} catch {}
try {
  db.exec("ALTER TABLE tenant_settings ADD COLUMN presenter_level_v2_overlay_layout TEXT DEFAULT '{\"x\":50,\"y\":50,\"scale\":1}'");
} catch {}
try {
  db.exec("ALTER TABLE tenant_settings ADD COLUMN gift_ranking_overlay_layout TEXT DEFAULT NULL");
} catch {}
try {
  db.exec("ALTER TABLE tenant_settings ADD COLUMN gift_ranking_vertical_overlay_layout TEXT DEFAULT NULL");
} catch {}
try {
  db.exec("ALTER TABLE tenant_settings ADD COLUMN likes_christmas_overlay_settings TEXT DEFAULT NULL");
} catch {}

// Catálogo de gifts sincronizado (DDL owner). Escrita: python/sync_gifts.py (único escritor).
db.exec(`
CREATE TABLE IF NOT EXISTS log_entries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tenant_id INTEGER NOT NULL,
  session_id TEXT,
  ts INTEGER NOT NULL,
  category TEXT,
  level TEXT,
  game TEXT,
  event TEXT,
  source TEXT,
  code TEXT,
  trace_id TEXT,
  game_id TEXT,
  duration_ms INTEGER,
  details TEXT,
  message TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_log_entries_tenant_id ON log_entries(tenant_id, id);
CREATE INDEX IF NOT EXISTS idx_log_entries_tenant_ts ON log_entries(tenant_id, ts);
`);
for (const [column, type] of [
  ["event", "TEXT"], ["source", "TEXT"], ["code", "TEXT"], ["trace_id", "TEXT"],
  ["game_id", "TEXT"], ["duration_ms", "INTEGER"], ["details", "TEXT"],
]) {
  try { db.exec(`ALTER TABLE log_entries ADD COLUMN ${column} ${type}`); } catch {}
}
db.exec("CREATE INDEX IF NOT EXISTS idx_log_entries_tenant_trace ON log_entries(tenant_id, trace_id, id)");
db.exec("CREATE INDEX IF NOT EXISTS idx_log_entries_tenant_session_game ON log_entries(tenant_id, session_id, game_id, id)");
// Interações por live (relatórios do streamer). Node é o único escritor (ingestão em lote).
db.exec(`
CREATE TABLE IF NOT EXISTS live_sessions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tenant_id INTEGER NOT NULL,
  room_id TEXT NOT NULL,
  engine TEXT DEFAULT '',
  username TEXT DEFAULT '',
  started_at INTEGER NOT NULL,
  ended_at INTEGER
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_live_sessions_room ON live_sessions(tenant_id, room_id);
CREATE INDEX IF NOT EXISTS idx_live_sessions_tenant ON live_sessions(tenant_id, started_at);

CREATE TABLE IF NOT EXISTS interactions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tenant_id INTEGER NOT NULL,
  room_id TEXT DEFAULT '',
  session_id INTEGER,
  ts INTEGER NOT NULL,
  type TEXT NOT NULL,
  user_id TEXT DEFAULT '',
  username TEXT DEFAULT '',
  nickname TEXT DEFAULT '',
  avatar TEXT DEFAULT '',
  value INTEGER DEFAULT 0,
  meta TEXT DEFAULT '',
  event_id TEXT DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_interactions_tenant_ts ON interactions(tenant_id, ts);
CREATE INDEX IF NOT EXISTS idx_interactions_tenant_room_type ON interactions(tenant_id, room_id, type, ts);
CREATE UNIQUE INDEX IF NOT EXISTS idx_interactions_event ON interactions(tenant_id, event_id) WHERE event_id <> '';

CREATE TABLE IF NOT EXISTS interaction_aggregates (
  tenant_id INTEGER NOT NULL,
  room_id TEXT NOT NULL DEFAULT '',
  bucket_minute INTEGER NOT NULL,
  type TEXT NOT NULL,
  user_id TEXT NOT NULL DEFAULT '',
  count INTEGER NOT NULL DEFAULT 0,
  value_sum INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (tenant_id, room_id, bucket_minute, type, user_id)
);
CREATE INDEX IF NOT EXISTS idx_interaction_agg_tenant ON interaction_aggregates(tenant_id, bucket_minute);

-- Níveis por usuário (presenteador = pay_grade; membro = fã-clube).
-- viewer_levels: o que o backend "sabe" do usuário (global).
-- live_viewer_levels: baseline capturado na 1ª aparição do usuário na live.
CREATE TABLE IF NOT EXISTS viewer_levels (
  tenant_id INTEGER NOT NULL,
  user_id TEXT NOT NULL,
  nickname TEXT DEFAULT '',
  avatar TEXT DEFAULT '',
  gifter_level INTEGER DEFAULT 0,
  gifter_grade TEXT DEFAULT '',
  fan_club_level INTEGER DEFAULT 0,
  fan_club_name TEXT DEFAULT '',
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (tenant_id, user_id)
);
CREATE TABLE IF NOT EXISTS live_viewer_levels (
  tenant_id INTEGER NOT NULL,
  room_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  nickname TEXT DEFAULT '',
  avatar TEXT DEFAULT '',
  gifter_level INTEGER DEFAULT 0,
  fan_club_level INTEGER DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (tenant_id, room_id, user_id)
);

-- Subidas de nível por live/eixo (presenteador|fanclub). Armazenamento dedicado,
-- com retenção maior que os detalhes de interactions (agregados históricos).
CREATE TABLE IF NOT EXISTS level_ups (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tenant_id INTEGER NOT NULL,
  room_id TEXT DEFAULT '',
  session_id INTEGER,
  user_id TEXT DEFAULT '',
  username TEXT DEFAULT '',
  nickname TEXT DEFAULT '',
  avatar TEXT DEFAULT '',
  axis TEXT NOT NULL,
  level_before INTEGER,
  level_after INTEGER NOT NULL,
  event_id TEXT DEFAULT '',
  ts INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_level_ups_reached
  ON level_ups(tenant_id, room_id, user_id, axis, level_after);
DROP INDEX IF EXISTS idx_level_ups_event;
CREATE UNIQUE INDEX IF NOT EXISTS idx_level_ups_event_axis
  ON level_ups(tenant_id, room_id, user_id, axis, event_id) WHERE event_id <> '';
CREATE INDEX IF NOT EXISTS idx_level_ups_tenant_ts ON level_ups(tenant_id, ts);
`);
db.exec(`
CREATE TABLE IF NOT EXISTS tenant_caca_config (
  tenant_id INTEGER PRIMARY KEY,
  prefix TEXT DEFAULT '',
  answer_mode TEXT DEFAULT 'both',
  show_ranking INTEGER DEFAULT 1,
  count INTEGER DEFAULT 10,
  display_json TEXT DEFAULT '{}',
  updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
);
`);
try { db.exec("ALTER TABLE tenant_caca_config ADD COLUMN answer_mode TEXT DEFAULT 'both'"); } catch {}
try { db.exec("ALTER TABLE tenant_caca_config ADD COLUMN show_ranking INTEGER DEFAULT 1"); } catch {}
try { db.exec("ALTER TABLE tenant_caca_config ADD COLUMN display_json TEXT DEFAULT '{}'"); } catch {}
db.exec(`
CREATE TABLE IF NOT EXISTS gifts (
  gid INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT UNIQUE,
  name TEXT NOT NULL,
  name_pt TEXT,
  diamond_count INTEGER DEFAULT 0,
  icon_url TEXT DEFAULT '',
  icon_local TEXT DEFAULT '',
  status TEXT DEFAULT 'active',
  first_seen INTEGER DEFAULT 0,
  last_seen INTEGER DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_gifts_name ON gifts(name);
CREATE TABLE IF NOT EXISTS gift_meta (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  last_sync INTEGER DEFAULT 0,
  last_sync_result TEXT DEFAULT ''
);
`);

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT UNIQUE NOT NULL,
  name TEXT NOT NULL DEFAULT '',
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'user',
  status TEXT NOT NULL DEFAULT 'active',
  plan TEXT NOT NULL DEFAULT 'free',
  tiktok_username TEXT NOT NULL DEFAULT '',
  tiktools_api_key TEXT NOT NULL DEFAULT '',
  room_code TEXT UNIQUE NOT NULL,
  features TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS registration_invites (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  token TEXT UNIQUE NOT NULL,
  created_by INTEGER,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  expires_at TEXT,
  used_at TEXT,
  used_by INTEGER,
  status TEXT NOT NULL DEFAULT 'active'
);
CREATE TABLE IF NOT EXISTS duelo_config (
  tenant_id INTEGER PRIMARY KEY,
  gifts TEXT NOT NULL DEFAULT '[]',
  active INTEGER NOT NULL DEFAULT 0,
  settings TEXT NOT NULL DEFAULT '{}'
);
CREATE TABLE IF NOT EXISTS players (
  username TEXT PRIMARY KEY,
  nickname TEXT,
  avatar TEXT,
  total_guesses INTEGER DEFAULT 0,
  total_wins INTEGER DEFAULT 0
);
CREATE TABLE IF NOT EXISTS games (
  game_id INTEGER PRIMARY KEY AUTOINCREMENT,
  tenant_id INTEGER,
  secret_word TEXT,
  winner TEXT,
  winner_nickname TEXT,
  winner_avatar TEXT,
  total_guesses INTEGER,
  played_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  room_id TEXT DEFAULT ''
);
CREATE TABLE IF NOT EXISTS tenant_settings (
  tenant_id INTEGER PRIMARY KEY,
  apenas_seguidores INTEGER DEFAULT 0,
  apenas_heart_me INTEGER DEFAULT 0,
  pct_dica INTEGER DEFAULT 70,
  pct_charada INTEGER DEFAULT 30,
  tts_rate REAL DEFAULT 1.0,
  tts_volume REAL DEFAULT 1.0,
  tts_voice TEXT DEFAULT '',
  chat_narr_enabled INTEGER DEFAULT 0,
  chat_narr_mode TEXT DEFAULT 'all',
  chat_narr_char TEXT DEFAULT '#',
  chat_narr_expressive_mode TEXT DEFAULT 'all',
  chat_narr_expressive_prefix TEXT DEFAULT '!',
  chat_narr_voice_strategy TEXT DEFAULT 'expressive',
  command_prefix TEXT DEFAULT '#',
  auto_round INTEGER DEFAULT 0,
  auto_round_pause INTEGER DEFAULT 20,
  riddle_auto_narrate INTEGER DEFAULT 1,
  tap_meta INTEGER DEFAULT 1000,
  boss_mode INTEGER DEFAULT 1,
  likes_overlay_layout TEXT DEFAULT '{"x":0,"y":0,"scale":1,"count":5}',
  likes_overlay_v2_layout TEXT DEFAULT '{"x":0,"y":0,"scale":1,"count":5}',
  presenter_level_overlay_layout TEXT DEFAULT '{"x":50,"y":50,"scale":1}',
  presenter_level_v2_overlay_layout TEXT DEFAULT '{"x":50,"y":50,"scale":1}',
  gift_ranking_overlay_layout TEXT DEFAULT NULL,
  gift_ranking_vertical_overlay_layout TEXT DEFAULT NULL,
  likes_christmas_overlay_settings TEXT DEFAULT NULL
);
CREATE TABLE IF NOT EXISTS tenant_gift_config (
  tenant_id INTEGER PRIMARY KEY,
  hint_gifts TEXT DEFAULT '[]',
  riddle_gifts TEXT DEFAULT '[]',
  sound_alerts TEXT DEFAULT '{}',
  size_gift TEXT DEFAULT '',
  letter_gift TEXT DEFAULT '',
  action_gifter_min_level INTEGER DEFAULT 30
);
CREATE TABLE IF NOT EXISTS tenant_history (
  tenant_id INTEGER PRIMARY KEY,
  last_id INTEGER DEFAULT 0,
  played_words TEXT DEFAULT '[]'
);
CREATE TABLE IF NOT EXISTS contextos (
  alvo TEXT PRIMARY KEY,
  gerado_em TEXT,
  ranking TEXT
);
CREATE TABLE IF NOT EXISTS batalha_players (
  tenant_id INTEGER,
  username TEXT,
  nickname TEXT,
  avatar TEXT,
  tap_wins INTEGER DEFAULT 0,
  coin_wins INTEGER DEFAULT 0,
  total_taps INTEGER DEFAULT 0,
  total_coins INTEGER DEFAULT 0,
  PRIMARY KEY (tenant_id, username)
);
CREATE TABLE IF NOT EXISTS batalha_rounds (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tenant_id INTEGER,
  room_id TEXT DEFAULT '',
  started_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  ended_at DATETIME,
  duration_s INTEGER,
  winner_tap_user TEXT,
  winner_tap_nickname TEXT,
  winner_tap_avatar TEXT,
  winner_coin_user TEXT,
  winner_coin_nickname TEXT,
  winner_coin_avatar TEXT,
  total_taps INTEGER DEFAULT 0,
  total_coins INTEGER DEFAULT 0
);
CREATE TABLE IF NOT EXISTS batalha_interactions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  round_id INTEGER,
  tenant_id INTEGER,
  room_id TEXT DEFAULT '',
  username TEXT,
  nickname TEXT,
  avatar TEXT,
  taps INTEGER DEFAULT 0,
  coins INTEGER DEFAULT 0
);
CREATE TABLE IF NOT EXISTS caca_palavras_encontradas (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tenant_id INTEGER,
  username TEXT,
  nickname TEXT,
  avatar TEXT,
  palavra TEXT,
  encontrada_em DATETIME DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS vpet_state (
  tenant_id INTEGER PRIMARY KEY,
  state TEXT NOT NULL,
  updated_at INTEGER DEFAULT 0
);
CREATE TABLE IF NOT EXISTS tres_acertos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tenant_id INTEGER,
  username TEXT,
  nickname TEXT,
  avatar TEXT,
  pontos INTEGER DEFAULT 0,
  usou_multiplicador INTEGER DEFAULT 0,
  criado_em DATETIME DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS banned_words (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  word TEXT UNIQUE NOT NULL
);
`);
db.exec(`
CREATE TABLE IF NOT EXISTS word_catalog (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  word TEXT NOT NULL,
  word_key TEXT NOT NULL UNIQUE,
  category TEXT NOT NULL DEFAULT 'geral',
  difficulty TEXT NOT NULL DEFAULT 'media' CHECK (difficulty IN ('facil','media','dificil')),
  status TEXT NOT NULL DEFAULT 'review' CHECK (status IN ('active','review','inactive')),
  source TEXT NOT NULL DEFAULT 'manual',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_word_catalog_status ON word_catalog(status, category, difficulty, id);
CREATE TABLE IF NOT EXISTS word_cycles (
  tenant_id INTEGER PRIMARY KEY,
  current_cycle INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS word_cycle_migrations (
  tenant_id INTEGER PRIMARY KEY,
  migrated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS word_usage (
  tenant_id INTEGER NOT NULL,
  cycle_id INTEGER NOT NULL,
  word_key TEXT NOT NULL,
  word TEXT NOT NULL,
  game_id INTEGER,
  game_type TEXT NOT NULL DEFAULT 'palavra',
  source TEXT NOT NULL DEFAULT 'draw',
  used_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (tenant_id, cycle_id, word_key)
);
CREATE INDEX IF NOT EXISTS idx_word_usage_tenant_time ON word_usage(tenant_id, used_at DESC);
CREATE INDEX IF NOT EXISTS idx_word_usage_word ON word_usage(word_key, used_at DESC);
CREATE TABLE IF NOT EXISTS word_draw_settings (
  tenant_id INTEGER PRIMARY KEY,
  categories TEXT NOT NULL DEFAULT '[]',
  difficulties TEXT NOT NULL DEFAULT '[]',
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
`);
function normalizeCatalogWord(value) {
  return String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLocaleLowerCase('pt-BR').trim();
}
try {
  const initialWords = readJsonFile(path.join(__dirname, '..', 'python', 'words.json'), []);
  const seedWord = db.prepare("INSERT OR IGNORE INTO word_catalog(word,word_key,category,difficulty,status,source) VALUES(?,?, 'geral','media','active','words.json')");
  const seedWords = db.transaction((words) => {
    for (const word of words) {
      const text = String(word || '').trim();
      const key = normalizeCatalogWord(text);
      if (text && key) seedWord.run(text, key);
    }
  });
  seedWords(Array.isArray(initialWords) ? initialWords : []);
} catch (error) {
  console.error('[word-catalog] seed failed:', error && error.name || 'Error');
}
try {
  const pendingHistory = db.prepare(`SELECT h.tenant_id,h.played_words FROM tenant_history h
    LEFT JOIN word_cycle_migrations m ON m.tenant_id=h.tenant_id WHERE m.tenant_id IS NULL`).all();
  const migrateLegacyWordUsage = db.transaction((rows) => {
    const addUsage = db.prepare("INSERT OR IGNORE INTO word_usage(tenant_id,cycle_id,word_key,word,source) VALUES(?,1,?,?,'legacy')");
    const mark = db.prepare('INSERT OR IGNORE INTO word_cycle_migrations(tenant_id) VALUES(?)');
    const addCycle = db.prepare('INSERT OR IGNORE INTO word_cycles(tenant_id,current_cycle) VALUES(?,1)');
    for (const row of rows) {
      let words = []; try { const parsed = JSON.parse(row.played_words || '[]'); words = Array.isArray(parsed) ? parsed : []; } catch {}
      addCycle.run(row.tenant_id);
      for (const word of words) if (typeof word === 'string' && word.trim())
        addUsage.run(row.tenant_id, normalizeCatalogWord(word), word.trim());
      mark.run(row.tenant_id);
    }
  });
  migrateLegacyWordUsage(pendingHistory);
} catch (error) {
  console.error('[word-catalog] history migration failed:', error && error.name || 'Error');
}
db.exec(`
CREATE TABLE IF NOT EXISTS app_schema_migrations (
  name TEXT PRIMARY KEY,
  applied_at DATETIME DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS active_game_recovery (
  tenant_id INTEGER PRIMARY KEY,
  checkpoint_json TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS active_live_connections (
  tenant_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  requested_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS live_like_ranking_state (
  tenant_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  room_id TEXT NOT NULL,
  ranking_json TEXT NOT NULL,
  event_ids_json TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
`);
try { db.exec("ALTER TABLE word_usage ADD COLUMN game_type TEXT NOT NULL DEFAULT 'palavra'"); } catch {}
const likesOverlayDefaultMigration = "likes_overlay_default_top_left_v1";
if (!db.prepare("SELECT 1 FROM app_schema_migrations WHERE name = ?").get(likesOverlayDefaultMigration)) {
  // A rota de edição ainda não existia quando 50/50 era o default, então esse
  // literal legado representa o posicionamento inicial incorreto, não uma escolha.
  db.prepare(`
    UPDATE tenant_settings
    SET likes_overlay_layout = '{"x":0,"y":0,"scale":1}'
    WHERE likes_overlay_layout = '{"x":50,"y":50,"scale":1}'
  `).run();
  db.prepare("INSERT INTO app_schema_migrations (name) VALUES (?)").run(likesOverlayDefaultMigration);
}
try { db.exec("ALTER TABLE batalha_rounds ADD COLUMN room_id TEXT DEFAULT ''"); } catch {}
try { db.exec("ALTER TABLE batalha_interactions ADD COLUMN room_id TEXT DEFAULT ''"); } catch {}
try { db.exec("ALTER TABLE users ADD COLUMN tiktok_engine TEXT NOT NULL DEFAULT 'tiktoklive'"); } catch {}

// ---------------- Suporte / Central de Ajuda (DDL) ----------------
// Tickets, sugestões, categorias, respostas rápidas e artigos de ajuda.
// Anexos NÃO ficam em public/: são gravados em node/data/support-files/<tenant>/
// (fora do versionamento) e entregues só por endpoint autenticado (routes/support.js).
db.exec(`
CREATE TABLE IF NOT EXISTS support_categories (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  slug TEXT UNIQUE NOT NULL,
  icon TEXT DEFAULT '',
  sort_order INTEGER DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS support_quick_replies (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  sort_order INTEGER DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS support_tickets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  category_id INTEGER,
  game_id TEXT DEFAULT '',
  subject TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'novo',
  priority TEXT NOT NULL DEFAULT 'normal',
  source_article_id INTEGER,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  closed_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_support_tickets_user ON support_tickets(user_id, id);
CREATE INDEX IF NOT EXISTS idx_support_tickets_status ON support_tickets(status, id);
CREATE TABLE IF NOT EXISTS support_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ticket_id INTEGER NOT NULL,
  sender_id INTEGER,
  sender_type TEXT NOT NULL DEFAULT 'user',
  message TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_support_messages_ticket ON support_messages(ticket_id, id);
CREATE TABLE IF NOT EXISTS support_attachments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ticket_id INTEGER NOT NULL,
  message_id INTEGER,
  file_path TEXT NOT NULL,
  mime_type TEXT DEFAULT '',
  size INTEGER DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_support_attachments_ticket ON support_attachments(ticket_id, id);
CREATE TABLE IF NOT EXISTS support_suggestions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  type TEXT NOT NULL DEFAULT 'outro',
  game_id TEXT DEFAULT '',
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'recebida',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_support_suggestions_user ON support_suggestions(user_id, id);
CREATE INDEX IF NOT EXISTS idx_support_suggestions_status ON support_suggestions(status, id);
CREATE TABLE IF NOT EXISTS help_categories (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  slug TEXT UNIQUE NOT NULL,
  icon TEXT DEFAULT '',
  sort_order INTEGER DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS help_articles (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  category_id INTEGER,
  game_id TEXT DEFAULT '',
  title TEXT NOT NULL,
  slug TEXT UNIQUE NOT NULL,
  summary TEXT DEFAULT '',
  content TEXT DEFAULT '',
  keywords TEXT DEFAULT '',
  published INTEGER NOT NULL DEFAULT 0,
  sort_order INTEGER DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_help_articles_category ON help_articles(category_id, sort_order, id);
CREATE INDEX IF NOT EXISTS idx_help_articles_published ON help_articles(published, id);
`);

// ---------------- Monitor de Servidor (DDL) ----------------
// Incidentes (histórico/ack) e silêncios por chave de regra. Timestamps em epoch ms.
db.exec(`
CREATE TABLE IF NOT EXISTS monitor_incidents (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  key TEXT NOT NULL,
  severity TEXT NOT NULL DEFAULT 'warning',
  title TEXT NOT NULL DEFAULT '',
  detail TEXT DEFAULT '',
  source TEXT DEFAULT '',
  status TEXT NOT NULL DEFAULT 'open',
  first_seen INTEGER NOT NULL,
  last_seen INTEGER NOT NULL,
  resolved_at INTEGER,
  ack_by INTEGER,
  ack_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_monitor_incidents_status ON monitor_incidents(status, last_seen);
CREATE INDEX IF NOT EXISTS idx_monitor_incidents_key ON monitor_incidents(key, status);
CREATE TABLE IF NOT EXISTS monitor_silences (
  key TEXT PRIMARY KEY,
  until INTEGER NOT NULL,
  created_by INTEGER,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS sound_library_assets (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  category TEXT NOT NULL,
  tags_json TEXT NOT NULL DEFAULT '[]',
  description TEXT NOT NULL DEFAULT '',
  storage_key TEXT,
  public_url TEXT,
  mime_type TEXT NOT NULL DEFAULT 'audio/mpeg',
  size_bytes INTEGER,
  duration_ms INTEGER,
  checksum_sha256 TEXT NOT NULL DEFAULT '',
  license_name TEXT NOT NULL DEFAULT '',
  license_url TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL DEFAULT '',
  commercial_use INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','published','archived')),
  created_by INTEGER,
  updated_by INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  published_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_sound_library_status_category ON sound_library_assets(status, category, name);
CREATE TABLE IF NOT EXISTS overlay_public_credentials (
  tenant_id INTEGER PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  token_ciphertext TEXT NOT NULL,
  notice_ack_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS diamond_tree_state (
  tenant_id INTEGER PRIMARY KEY,
  diamonds_per_light INTEGER NOT NULL DEFAULT 500,
  sleigh_min_diamonds INTEGER NOT NULL DEFAULT 500,
  room_id TEXT NOT NULL DEFAULT '',
  total_diamonds INTEGER NOT NULL DEFAULT 0,
  gifts_json TEXT NOT NULL DEFAULT '[]',
  event_ids_json TEXT NOT NULL DEFAULT '[]',
  updated_at INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS gift_gallery_state (
  tenant_id INTEGER PRIMARY KEY,
  settings_json TEXT NOT NULL DEFAULT '{}',
  state_json TEXT NOT NULL DEFAULT '{}',
  updated_at INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS live_league_overlay_settings (
  tenant_id INTEGER PRIMARY KEY,
  settings_json TEXT NOT NULL DEFAULT '{}',
  updated_at INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS live_league_overlay_state (
  tenant_id INTEGER NOT NULL,
  room_id TEXT NOT NULL,
  state_json TEXT NOT NULL DEFAULT '{}',
  updated_at INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (tenant_id, room_id)
);
`);

try { db.exec("ALTER TABLE diamond_tree_state ADD COLUMN sleigh_min_diamonds INTEGER NOT NULL DEFAULT 500"); } catch {}

const CODE_CHARS = "abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789";
function makeRoomCode(len = 8) {
  let code = "";
  const bytes = crypto.randomBytes(len);
  for (let i = 0; i < len; i++) code += CODE_CHARS[bytes[i] % CODE_CHARS.length];
  return code;
}

function createUser({ email, name, password_hash, role = "user", plan = "free", tiktok_username = "", tiktools_api_key = "", tiktok_engine = "tiktoklive", features = {} }) {
  const code = makeRoomCode();
  const stmt = db.prepare(
    `INSERT INTO users (email, name, password_hash, role, plan, tiktok_username, tiktools_api_key, tiktok_engine, room_code, features)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  const info = stmt.run(email, name, password_hash, role, plan, tiktok_username, tiktools_api_key, tiktok_engine, code, JSON.stringify(features || {}));
  return info.lastInsertRowid;
}

// ---------------- Convites de cadastro ----------------

function createInvite({ created_by = null, expires_in_days = 7 } = {}) {
  const token = crypto.randomBytes(18).toString("base64url");
  const expiresAt = expires_in_days > 0
    ? new Date(Date.now() + expires_in_days * 86400000).toISOString()
    : null;
  const info = db.prepare(
    "INSERT INTO registration_invites (token, created_by, expires_at, status) VALUES (?, ?, ?, 'active')"
  ).run(token, created_by, expiresAt);
  return { id: info.lastInsertRowid, token, expires_at: expiresAt };
}

function getInviteByToken(token) {
  return db.prepare("SELECT * FROM registration_invites WHERE token = ?").get(token);
}

function listInvites(limit = 100) {
  return db.prepare(
    `SELECT i.id, i.token, i.created_by, i.created_at, i.expires_at, i.used_at, i.status,
            u.email AS used_by_email
     FROM registration_invites i
     LEFT JOIN users u ON u.id = i.used_by
     ORDER BY i.created_at DESC
     LIMIT ?`
  ).all(limit);
}

function revokeInvite(id) {
  const info = db.prepare(
    "UPDATE registration_invites SET status = 'revoked' WHERE id = ? AND status = 'active'"
  ).run(id);
  return info.changes > 0;
}

function validateInvite(inv) {
  if (!inv) return { ok: false, error: "Este convite já foi utilizado ou expirou." };
  if (inv.status === "revoked") return { ok: false, error: "Este convite foi revogado." };
  if (inv.status === "used") return { ok: false, error: "Este convite já foi utilizado ou expirou." };
  if (inv.expires_at && inv.expires_at < new Date().toISOString()) {
    return { ok: false, error: "Este convite já foi utilizado ou expirou.", expired: true };
  }
  return { ok: true };
}

// CORDA: regras persistentes por tenant; partidas ativas permanecem efêmeras.
db.exec(`CREATE TABLE IF NOT EXISTS corda_config (
  tenant_id INTEGER PRIMARY KEY, config TEXT NOT NULL DEFAULT '{}'
)`);
function registerWithInvite({ email, name, password_hash, token, role = "user" }) {
  const run = db.transaction(() => {
    const inv = getInviteByToken(token);
    const st = validateInvite(inv);
    if (!st.ok) {
      if (st.expired) {
        db.prepare("UPDATE registration_invites SET status = 'expired' WHERE id = ?").run(inv.id);
      }
      throw new Error(st.error);
    }
    const id = createUser({
      email,
      name,
      password_hash,
      role,
      plan: "free",
      features: { bichinho: false, duelo: false, ring_arena: false },
    });
    const consumed = db.prepare(
      "UPDATE registration_invites SET status = 'used', used_at = datetime('now'), used_by = ? WHERE token = ? AND status = 'active'"
    ).run(id, token);
    if (consumed.changes !== 1) {
      throw new Error("Este convite já foi utilizado ou expirou.");
    }
    return id;
  });
  return run();
}

function getUserByEmail(email) {
  return db.prepare("SELECT * FROM users WHERE email = ?").get(String(email).toLowerCase().trim());
}

function getUserById(id) {
  return db.prepare("SELECT * FROM users WHERE id = ?").get(id);
}

function getUserByRoomCode(code) {
  return db.prepare("SELECT * FROM users WHERE room_code = ?").get(code);
}

function updateUser(id, fields) {
  const allowed = ["name", "password_hash", "role", "status", "plan", "tiktok_username", "tiktools_api_key", "tiktok_engine", "features"];
  const keys = Object.keys(fields).filter((k) => allowed.includes(k));
  if (keys.length === 0) return false;
  const setClause = keys.map((k) => `${k} = ?`).join(", ");
  const values = keys.map((k) => {
    if (k === "features") return typeof fields[k] === "string" ? fields[k] : JSON.stringify(fields[k] || {});
    return fields[k];
  });
  db.prepare(`UPDATE users SET ${setClause} WHERE id = ?`).run(...values, id);
  return true;
}

function listUsers() {
  return db.prepare("SELECT * FROM users ORDER BY id").all();
}

function countUsers() {
  return db.prepare("SELECT COUNT(*) AS c FROM users").get().c;
}

function countAdmins() {
  return db.prepare("SELECT COUNT(*) AS c FROM users WHERE role = 'admin'").get().c;
}

function publicUser(user) {
  if (!user) return null;
  const { password_hash, tiktools_api_key, features, ...rest } = user;
  let feats = {};
  if (features) {
    try { feats = typeof features === "string" ? JSON.parse(features) : (features || {}); } catch { feats = {}; }
  }
  return {
    ...rest,
    features: feats,
    tiktools_api_key: tiktools_api_key ? maskKey(tiktools_api_key) : "",
  };
}

function maskKey(key) {
  if (!key) return "";
  if (key.length <= 6) return "******";
  return key.slice(0, 3) + "*****" + key.slice(-3);
}

// ---------------- Config por tenant (SQL) ----------------

function getTenantSettings(tenantId) {
  const row = db.prepare("SELECT * FROM tenant_settings WHERE tenant_id = ?").get(tenantId);
  if (!row) return { ...DEFAULT_SETTINGS };
  return {
    apenas_seguidores: !!row.apenas_seguidores,
    apenas_heart_me: !!row.apenas_heart_me,
    pct_dica: row.pct_dica,
    pct_charada: row.pct_charada,
    tts_rate: row.tts_rate,
    tts_volume: row.tts_volume === null || row.tts_volume === undefined ? 1.0 : row.tts_volume,
    tts_voice: row.tts_voice,
    chat_narr_enabled: !!row.chat_narr_enabled,
    chat_narr_mode: row.chat_narr_mode,
    chat_narr_char: (row.chat_narr_char === null || row.chat_narr_char === undefined) ? "#" : row.chat_narr_char,
    chat_narr_expressive_mode: row.chat_narr_expressive_mode === "prefix" ? "prefix" : "all",
    chat_narr_expressive_prefix: (row.chat_narr_expressive_prefix || "!"),
    chat_narr_voice_strategy: ["standard", "expressive", "both"].includes(row.chat_narr_voice_strategy)
      ? row.chat_narr_voice_strategy : "expressive",
    command_prefix: (row.command_prefix === null || row.command_prefix === undefined) ? "#" : row.command_prefix,
    auto_round: !!row.auto_round,
    auto_round_pause: (row.auto_round_pause === null || row.auto_round_pause === undefined) ? 20 : row.auto_round_pause,
    riddle_auto_narrate: row.riddle_auto_narrate === 0 ? false : true,
    tap_meta: (row.tap_meta === null || row.tap_meta === undefined) ? 1000 : row.tap_meta,
    boss_mode: row.boss_mode === 0 ? false : true,
  };
}

function saveTenantSettings(tenantId, s) {
  db.prepare(`
    INSERT INTO tenant_settings (tenant_id, apenas_seguidores, apenas_heart_me, pct_dica, pct_charada, tts_rate, tts_volume, tts_voice, chat_narr_enabled, chat_narr_mode, chat_narr_char, chat_narr_expressive_mode, chat_narr_expressive_prefix, chat_narr_voice_strategy, command_prefix, auto_round, auto_round_pause, riddle_auto_narrate, tap_meta, boss_mode)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(tenant_id) DO UPDATE SET
      apenas_seguidores=excluded.apenas_seguidores,
      apenas_heart_me=excluded.apenas_heart_me,
      pct_dica=excluded.pct_dica,
      pct_charada=excluded.pct_charada,
      tts_rate=excluded.tts_rate,
      tts_volume=excluded.tts_volume,
      tts_voice=excluded.tts_voice,
      chat_narr_enabled=excluded.chat_narr_enabled,
      chat_narr_mode=excluded.chat_narr_mode,
      chat_narr_char=excluded.chat_narr_char,
      chat_narr_expressive_mode=excluded.chat_narr_expressive_mode,
      chat_narr_expressive_prefix=excluded.chat_narr_expressive_prefix,
      chat_narr_voice_strategy=excluded.chat_narr_voice_strategy,
      command_prefix=excluded.command_prefix,
      auto_round=excluded.auto_round,
      auto_round_pause=excluded.auto_round_pause,
      riddle_auto_narrate=excluded.riddle_auto_narrate,
      tap_meta=excluded.tap_meta,
      boss_mode=excluded.boss_mode
  `).run(
    tenantId,
    s.apenas_seguidores ? 1 : 0,
    s.apenas_heart_me ? 1 : 0,
    s.pct_dica,
    s.pct_charada,
    s.tts_rate,
    s.tts_volume === undefined ? 1.0 : s.tts_volume,
    s.tts_voice || "",
    s.chat_narr_enabled ? 1 : 0,
    s.chat_narr_mode || "all",
    (s.chat_narr_char === null || s.chat_narr_char === undefined) ? "#" : s.chat_narr_char,
    s.chat_narr_expressive_mode === "prefix" ? "prefix" : "all",
    (s.chat_narr_expressive_prefix || "!").slice(0, 1),
    ["standard", "expressive", "both"].includes(s.chat_narr_voice_strategy) ? s.chat_narr_voice_strategy : "expressive",
    (s.command_prefix === null || s.command_prefix === undefined) ? "#" : s.command_prefix,
    s.auto_round ? 1 : 0,
    (s.auto_round_pause === null || s.auto_round_pause === undefined) ? 20 : s.auto_round_pause,
    s.riddle_auto_narrate === false ? 0 : 1,
    (s.tap_meta === null || s.tap_meta === undefined) ? 1000 : s.tap_meta,
    s.boss_mode === false ? 0 : 1
  );
}

function tenantDataPath(tenantId) {
  const dir = path.join(__dirname, "data", String(tenantId));
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function readJsonFile(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf-8"));
  } catch {
    return fallback;
  }
}

supportDb.seedSupportData();
soundLibraryDb.seedSoundLibraryAssets(require("./lib/sound-library").SEED_ASSETS);

module.exports = {
  ...liveLeagueOverlayDb,
  ...diamondTreeDb,
  ...soundLibraryDb,
  ...publicOverlaysDb,
  ...gamesStateDb,
  ...wordCatalogGiftsDb,
  ...logsInteractionsLevelsDb,
  ...supportDb,
  ...monitorDb,
  ...overlaysLayoutDb,
  db,
  DEFAULT_SETTINGS,
  createUser,
  createInvite,
  getInviteByToken,
  ...giftGalleryDb,
  listInvites,
  revokeInvite,
  validateInvite,
  registerWithInvite,
  getUserByEmail,
  getUserById,
  getUserByRoomCode,
  updateUser,
  listUsers,
  countUsers,
  countAdmins,
  publicUser,
  getTenantSettings,
  saveTenantSettings,
  tenantDataPath,
  readJsonFile,
  // Suporte / Central de Ajuda
  // Monitor de Servidor
};
