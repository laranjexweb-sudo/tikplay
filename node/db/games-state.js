"use strict";

// Game configuration, state, recovery, alerts, rankings and history persistence.
// The root db module owns the SQLite connection and all DDL.
module.exports = function createGamesStateDb(db) {
  function getCordaConfig(tenantId) {
    const row = db.prepare("SELECT config FROM corda_config WHERE tenant_id = ?").get(tenantId);
    try { return JSON.parse(row?.config || '{}'); } catch { return {}; }
  }
  function saveCordaConfig(tenantId, config) {
    db.prepare(`INSERT INTO corda_config (tenant_id, config) VALUES (?, ?)
      ON CONFLICT(tenant_id) DO UPDATE SET config=excluded.config`).run(tenantId, JSON.stringify(config));
    return getCordaConfig(tenantId);
  }

  // ---------------- Duelo 1x1 ----------------

  function getDueloConfig(tenantId) {
    const row = db.prepare("SELECT gifts, active, settings FROM duelo_config WHERE tenant_id = ?").get(tenantId);
    if (!row) return { gifts: [], active: false, settings: {} };
    let gifts = [];
    let settings = {};
    try { gifts = JSON.parse(row.gifts || "[]"); } catch {}
    try { settings = JSON.parse(row.settings || "{}"); } catch {}
    return { gifts, active: !!row.active, settings };
  }

  function saveDueloConfig(tenantId, cfg) {
    const gifts = Array.isArray(cfg && cfg.gifts) ? cfg.gifts : [];
    const active = !!(cfg && cfg.active);
    const settings = (cfg && cfg.settings && typeof cfg.settings === "object") ? cfg.settings : {};
    db.prepare(`
      INSERT INTO duelo_config (tenant_id, gifts, active, settings)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(tenant_id) DO UPDATE SET
        gifts=excluded.gifts,
        active=excluded.active,
        settings=excluded.settings
    `).run(tenantId, JSON.stringify(gifts), active ? 1 : 0, JSON.stringify(settings));
    return getDueloConfig(tenantId);
  }

  function saveActiveGameRecovery(tenantId, checkpoint) {
    const id = Number(tenantId);
    if (!Number.isInteger(id) || id <= 0 || !checkpoint || checkpoint.version !== 1) return false;
    db.prepare(`INSERT INTO active_game_recovery (tenant_id, checkpoint_json, updated_at)
      VALUES (?, ?, ?)
      ON CONFLICT(tenant_id) DO UPDATE SET checkpoint_json=excluded.checkpoint_json, updated_at=excluded.updated_at`)
      .run(id, JSON.stringify(checkpoint), Date.now());
    return true;
  }

  function getActiveGameRecovery(tenantId, maxAgeMs = 24 * 60 * 60 * 1000) {
    const id = Number(tenantId);
    if (!Number.isInteger(id) || id <= 0) return null;
    const row = db.prepare("SELECT checkpoint_json, updated_at FROM active_game_recovery WHERE tenant_id = ?").get(id);
    if (!row) return null;
    if (Date.now() - Number(row.updated_at || 0) > maxAgeMs) {
      clearActiveGameRecovery(id);
      return null;
    }
    try {
      const checkpoint = JSON.parse(row.checkpoint_json);
      return checkpoint && checkpoint.version === 1 ? checkpoint : null;
    } catch {
      clearActiveGameRecovery(id);
      return null;
    }
  }

  function clearActiveGameRecovery(tenantId) {
    const id = Number(tenantId);
    if (!Number.isInteger(id) || id <= 0) return false;
    db.prepare("DELETE FROM active_game_recovery WHERE tenant_id = ?").run(id);
    return true;
  }

  function saveLiveLikesState(tenantId, state) {
    const id = Number(tenantId);
    const roomId = String(state && state.room_id || "").trim();
    if (!Number.isInteger(id) || id <= 0 || !roomId) return false;
    const ranking = Array.isArray(state.ranking) ? state.ranking.slice(0, 50000).map((entry) => {
      const user = String(entry && entry.user || "").trim().slice(0, 256);
      const likes = Math.max(0, Math.floor(Number(entry && entry.likes) || 0));
      if (!user || !likes) return null;
      return {
        user_id: String(entry && entry.user_id || "").trim().slice(0, 256),
        user,
        nickname: String(entry.nickname || user).slice(0, 256),
        avatar: String(entry.avatar || "").slice(0, 2048),
        likes,
      };
    }).filter(Boolean) : [];
    const eventIds = Array.isArray(state.event_ids)
      ? state.event_ids.slice(-2000).map(value => String(value || "").slice(0, 256)).filter(Boolean)
      : [];
    db.prepare(`INSERT INTO live_like_ranking_state (tenant_id, room_id, ranking_json, event_ids_json, updated_at)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(tenant_id) DO UPDATE SET room_id=excluded.room_id,
        ranking_json=excluded.ranking_json, event_ids_json=excluded.event_ids_json, updated_at=excluded.updated_at`)
      .run(id, roomId.slice(0, 256), JSON.stringify(ranking), JSON.stringify(eventIds), Date.now());
    return true;
  }

  function getLiveLikesState(tenantId) {
    const id = Number(tenantId);
    if (!Number.isInteger(id) || id <= 0) return null;
    const row = db.prepare("SELECT room_id, ranking_json, event_ids_json FROM live_like_ranking_state WHERE tenant_id = ?").get(id);
    if (!row || !row.room_id) return null;
    try {
      const ranking = JSON.parse(row.ranking_json || "[]");
      const eventIds = JSON.parse(row.event_ids_json || "[]");
      return {
        room_id: String(row.room_id),
        ranking: Array.isArray(ranking) ? ranking : [],
        event_ids: Array.isArray(eventIds) ? eventIds : [],
      };
    } catch {
      return null;
    }
  }

  function saveActiveLiveConnection(tenantId) {
    const id = Number(tenantId);
    if (!Number.isInteger(id) || id <= 0) return false;
    db.prepare(`INSERT INTO active_live_connections (tenant_id, requested_at) VALUES (?, ?)
      ON CONFLICT(tenant_id) DO UPDATE SET requested_at=excluded.requested_at`).run(id, Date.now());
    return true;
  }

  function clearActiveLiveConnection(tenantId) {
    const id = Number(tenantId);
    if (!Number.isInteger(id) || id <= 0) return false;
    db.prepare("DELETE FROM active_live_connections WHERE tenant_id=?").run(id);
    return true;
  }

  function hasActiveLiveConnection(tenantId) {
    const id = Number(tenantId);
    if (!Number.isInteger(id) || id <= 0) return false;
    return Boolean(db.prepare("SELECT 1 FROM active_live_connections WHERE tenant_id=?").get(id));
  }

  function listActiveLiveConnections() {
    return db.prepare("SELECT tenant_id FROM active_live_connections ORDER BY requested_at").all()
      .map(row => Number(row.tenant_id)).filter(id => Number.isInteger(id) && id > 0);
  }

  function getTenantGiftConfig(tenantId) {
    const row = db.prepare("SELECT hint_gifts, riddle_gifts, size_gift, letter_gift FROM tenant_gift_config WHERE tenant_id = ?").get(tenantId);
    if (!row) return { hint_gifts: [], riddle_gifts: [], size_gift: "", letter_gift: "" };
    let hg = [], rg = [];
    try { hg = JSON.parse(row.hint_gifts || "[]"); } catch {}
    try { rg = JSON.parse(row.riddle_gifts || "[]"); } catch {}
    return { hint_gifts: hg, riddle_gifts: rg, size_gift: row.size_gift || "", letter_gift: row.letter_gift || "" };
  }

  function saveTenantGiftConfig(tenantId, hint_gifts, riddle_gifts, size_gift, letter_gift) {
    db.prepare(`
      INSERT INTO tenant_gift_config (tenant_id, hint_gifts, riddle_gifts, size_gift, letter_gift)
      VALUES (?,?,?,?,?)
      ON CONFLICT(tenant_id) DO UPDATE SET hint_gifts=excluded.hint_gifts, riddle_gifts=excluded.riddle_gifts, size_gift=excluded.size_gift, letter_gift=excluded.letter_gift
    `).run(tenantId, JSON.stringify(hint_gifts || []), JSON.stringify(riddle_gifts || []), String(size_gift || ""), String(letter_gift || ""));
  }

  function defaultCacaDisplay(preset = "vertical") {
    if (preset === "landscape") return { preset, safe_top: 8, safe_bottom: 12, safe_left: 5, safe_right: 5 };
    return { preset: "vertical", safe_top: 13, safe_bottom: 22, safe_left: 4, safe_right: 4 };
  }

  function normalizeCacaDisplay(value) {
    const preset = ["vertical", "landscape", "custom"].includes(value && value.preset) ? value.preset : "vertical";
    if (preset !== "custom") return defaultCacaDisplay(preset);
    const pct = (key, fallback, max) => {
      const raw = Number(value[key]);
      return Math.max(0, Math.min(max, Math.round(Number.isFinite(raw) ? raw : fallback)));
    };
    const display = {
      preset,
      safe_top: pct("safe_top", 13, 35),
      safe_bottom: pct("safe_bottom", 22, 35),
      safe_left: pct("safe_left", 4, 20),
      safe_right: pct("safe_right", 4, 20),
    };
    return display;
  }

  function getCacaConfig(tenantId) {
    const row = db.prepare("SELECT prefix, answer_mode, show_ranking, count, display_json FROM tenant_caca_config WHERE tenant_id = ?").get(tenantId);
    if (!row) return { prefix: "", answer_mode: "both", show_ranking: true, count: 10, display: defaultCacaDisplay() };
    let display = {};
    try { display = JSON.parse(row.display_json || "{}"); } catch {}
    return {
      prefix: row.prefix || "",
      answer_mode: ["word", "coordinates", "both"].includes(row.answer_mode) ? row.answer_mode : "both",
      show_ranking: row.show_ranking !== 0,
      count: row.count || 10,
      display: normalizeCacaDisplay(display),
    };
  }

  function saveCacaConfig(tenantId, cfg) {
    const prefix = String((cfg && cfg.prefix != null) ? cfg.prefix : "").trim().slice(0, 8);
    const answerMode = ["word", "coordinates", "both"].includes(cfg && cfg.answer_mode) ? cfg.answer_mode : "both";
    const showRanking = cfg && cfg.show_ranking !== undefined
      ? (cfg.show_ranking ? 1 : 0)
      : (getCacaConfig(tenantId).show_ranking ? 1 : 0);
    const count = Math.max(4, Math.min(16, parseInt((cfg && cfg.count != null) ? cfg.count : 10, 10) || 10));
    const display = normalizeCacaDisplay(cfg && cfg.display !== undefined ? cfg.display : getCacaConfig(tenantId).display);
    db.prepare(`
      INSERT INTO tenant_caca_config (tenant_id, prefix, answer_mode, show_ranking, count, display_json)
      VALUES (?,?,?,?,?,?)
      ON CONFLICT(tenant_id) DO UPDATE SET prefix=excluded.prefix, answer_mode=excluded.answer_mode,
        show_ranking=excluded.show_ranking, count=excluded.count, display_json=excluded.display_json, updated_at=CURRENT_TIMESTAMP
    `).run(tenantId, prefix, answerMode, showRanking, count, JSON.stringify(display));
    return { prefix, answer_mode: answerMode, show_ranking: !!showRanking, count, display };
  }

  function getTresGiftConfig(tenantId) {
    const row = db.prepare("SELECT tres_gifts FROM tenant_gift_config WHERE tenant_id = ?").get(tenantId);
    if (!row || !row.tres_gifts) return { size: "", letter: "", ticket: "", stage_times: [120, 60, 30], stage_points: [30, 20, 10] };
    try {
      const raw = JSON.parse(row.tres_gifts);
      return {
        size: String(raw.size || ""),
        letter: String(raw.letter || ""),
        ticket: String(raw.ticket || ""),
        stage_times: Array.isArray(raw.stage_times) ? raw.stage_times.map(Number) : [120, 60, 30],
        stage_points: Array.isArray(raw.stage_points) ? raw.stage_points.map(Number) : [30, 20, 10],
      };
    } catch {
      return { size: "", letter: "", ticket: "", stage_times: [120, 60, 30], stage_points: [30, 20, 10] };
    }
  }

  function saveTresGiftConfig(tenantId, config) {
    db.prepare(`
      INSERT INTO tenant_gift_config (tenant_id, tres_gifts)
      VALUES (?,?)
      ON CONFLICT(tenant_id) DO UPDATE SET tres_gifts=excluded.tres_gifts
    `).run(tenantId, JSON.stringify({
      size: String((config && config.size) || ""),
      letter: String((config && config.letter) || ""),
      ticket: String((config && config.ticket) || ""),
      stage_times: Array.isArray(config && config.stage_times) ? config.stage_times.map(Number) : [120, 60, 30],
      stage_points: Array.isArray(config && config.stage_points) ? config.stage_points.map(Number) : [30, 20, 10],
    }));
  }

  function getSoundAlerts(tenantId) {
    const row = db.prepare("SELECT sound_alerts FROM tenant_gift_config WHERE tenant_id = ?").get(tenantId);
    if (!row || !row.sound_alerts) return {};
    try {
      const raw = JSON.parse(row.sound_alerts);
      const out = {};
      for (const [gift, val] of Object.entries(raw || {})) {
        if (typeof val === "string") out[gift] = { normal: val, combo: "" };
        else out[gift] = { normal: val.normal || "", combo: val.combo || "" };
      }
      return out;
    } catch { return {}; }
  }

  function saveSoundAlert(tenantId, gift, slot, url) {
    const cur = getSoundAlerts(tenantId);
    const entry = cur[gift] || { normal: "", combo: "" };
    if (slot === "combo") entry.combo = url || "";
    else entry.normal = url || "";
    if (!entry.normal && !entry.combo) delete cur[gift];
    else cur[gift] = entry;
    db.prepare(`
      INSERT INTO tenant_gift_config (tenant_id, hint_gifts, riddle_gifts, sound_alerts)
      VALUES (?,?,?,?)
      ON CONFLICT(tenant_id) DO UPDATE SET sound_alerts=excluded.sound_alerts
    `).run(tenantId, "[]", "[]", JSON.stringify(cur));
  }

  function getActionGifterMinLevel(tenantId) {
    const row = db.prepare("SELECT action_gifter_min_level FROM tenant_gift_config WHERE tenant_id = ?").get(tenantId);
    const level = Number(row && row.action_gifter_min_level);
    return Number.isInteger(level) ? Math.max(1, Math.min(50, level)) : 30;
  }

  function saveActionGifterMinLevel(tenantId, value) {
    const level = Math.max(1, Math.min(50, Math.round(Number(value) || 30)));
    db.prepare(`
      INSERT INTO tenant_gift_config (tenant_id, action_gifter_min_level)
      VALUES (?, ?)
      ON CONFLICT(tenant_id) DO UPDATE SET action_gifter_min_level=excluded.action_gifter_min_level
    `).run(tenantId, level);
    return level;
  }

  // ---------------- Histórico / ranking (SQL) ----------------

  function getTenantHistory(tenantId) {
    const row = db.prepare("SELECT last_id, played_words FROM tenant_history WHERE tenant_id = ?").get(tenantId);
    if (!row) return { last_id: 0, played_words: [] };
    let pw = [];
    try { pw = JSON.parse(row.played_words || "[]"); } catch {}
    return { last_id: row.last_id, played_words: pw };
  }

  function saveTenantHistory(tenantId, last_id, played_words) {
    db.prepare(`
      INSERT INTO tenant_history (tenant_id, last_id, played_words)
      VALUES (?,?,?)
      ON CONFLICT(tenant_id) DO UPDATE SET last_id=excluded.last_id, played_words=excluded.played_words
    `).run(tenantId, last_id, JSON.stringify(played_words || []));
  }

  // ---------------- Logs persistidos (histórico por streamer) ----------------

  // Retenção por idade e limite de volume por tenant (política de privacidade/operação).

  function getGames(tenantId, limit) {
    const rows = db.prepare(
      `SELECT game_id, secret_word, winner, winner_nickname, winner_avatar, total_guesses, played_at
       FROM games WHERE tenant_id = ? ORDER BY game_id DESC LIMIT ?`
    ).all(tenantId, limit || 1000);
    return rows.map(r => ({
      id: r.game_id,
      word: r.secret_word,
      winner: r.winner,
      nickname: r.winner_nickname,
      avatar: r.winner_avatar,
      guesses: r.total_guesses,
      time: r.played_at,
    })).reverse();
  }

  function getGamesPaged(tenantId, opts) {
    const page = Math.max(1, parseInt(opts.page, 10) || 1);
    const pageSize = Math.max(1, Math.min(100, parseInt(opts.pageSize, 10) || 10));
    const search = String(opts.search || "").trim();
    let from = String(opts.from || "").trim();
    let to = String(opts.to || "").trim();
    if (from && !/T/.test(from)) from += "T00:00:00";
    if (to && !/T/.test(to)) to += "T23:59:59";
    const where = ["tenant_id = ?"];
    const params = [tenantId];
    if (search) {
      where.push("(winner LIKE ? OR winner_nickname LIKE ? OR secret_word LIKE ?)");
      const s = `%${search}%`;
      params.push(s, s, s);
    }
    if (from) { where.push("played_at >= ?"); params.push(from); }
    if (to) { where.push("played_at <= ?"); params.push(to); }
    const w = where.join(" AND ");
    const total = db.prepare(`SELECT COUNT(*) c FROM games WHERE ${w}`).get(...params).c;
    const rows = db.prepare(
      `SELECT game_id, secret_word, winner, winner_nickname, winner_avatar, total_guesses, played_at
       FROM games WHERE ${w} ORDER BY game_id DESC LIMIT ? OFFSET ?`
    ).all(...params, pageSize, (page - 1) * pageSize);
    const items = rows.map(r => ({
      id: r.game_id,
      word: r.secret_word,
      winner: r.winner,
      nickname: r.winner_nickname,
      avatar: r.winner_avatar,
      guesses: r.total_guesses,
      time: r.played_at,
    }));
    return { items, total, page, pageSize };
  }

  function getWeeklyWins(tenantId, limit) {
    const d = new Date();
    const day = (d.getUTCDay() + 6) % 7; // 0 = segunda
    const start = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - day, 0, 0, 0, 0));
    const iso = start.toISOString().replace("T", " ").slice(0, 19);
    const rows = db.prepare(`
      SELECT w.winner, w.winner_nickname, w.winner_avatar, cnt.wins
      FROM (
        SELECT winner, winner_nickname, winner_avatar,
               ROW_NUMBER() OVER (PARTITION BY winner ORDER BY played_at DESC, game_id DESC) AS rn
        FROM games
        WHERE tenant_id = ? AND played_at >= ? AND winner IS NOT NULL AND winner != 'Ninguém'
      ) w
      JOIN (
        SELECT winner, COUNT(*) AS wins
        FROM games
        WHERE tenant_id = ? AND played_at >= ? AND winner IS NOT NULL AND winner != 'Ninguém'
        GROUP BY winner
      ) cnt ON cnt.winner = w.winner
      WHERE w.rn = 1
      ORDER BY cnt.wins DESC, w.winner ASC
      LIMIT ?
    `).all(tenantId, iso, tenantId, iso, limit || 10);
    return rows.map(r => ({ winner: r.winner, nickname: r.winner_nickname, avatar: r.winner_avatar, wins: r.wins }));
  }

  function getLiveWins(tenantId, roomId, limit) {
    if (!roomId) return [];
    const rows = db.prepare(`
      SELECT w.winner, w.winner_nickname, w.winner_avatar, cnt.wins
      FROM (
        SELECT winner, winner_nickname, winner_avatar,
               ROW_NUMBER() OVER (PARTITION BY winner ORDER BY played_at DESC, game_id DESC) AS rn
        FROM games
        WHERE tenant_id = ? AND room_id = ? AND winner IS NOT NULL AND winner != 'Ninguém'
      ) w
      JOIN (
        SELECT winner, COUNT(*) AS wins
        FROM games
        WHERE tenant_id = ? AND room_id = ? AND winner IS NOT NULL AND winner != 'Ninguém'
        GROUP BY winner
      ) cnt ON cnt.winner = w.winner
      WHERE w.rn = 1
      ORDER BY cnt.wins DESC, w.winner ASC
      LIMIT ?
    `).all(tenantId, roomId, tenantId, roomId, limit || 10);
    return rows.map(r => ({ winner: r.winner, nickname: r.winner_nickname, avatar: r.winner_avatar, wins: r.wins }));
  }

  // ---------------- Contextos (SQL) ----------------

  function getContexto(alvo) {
    const row = db.prepare("SELECT ranking FROM contextos WHERE alvo = ?").get(alvo);
    if (!row) return null;
    try { return JSON.parse(row.ranking); } catch { return null; }
  }

  function saveContexto(alvo, gerado_em, ranking) {
    db.prepare(`
      INSERT INTO contextos (alvo, gerado_em, ranking) VALUES (?,?,?)
      ON CONFLICT(alvo) DO UPDATE SET gerado_em=excluded.gerado_em, ranking=excluded.ranking
    `).run(alvo, gerado_em, JSON.stringify(ranking));
  }

  function listContextos() {
    return db.prepare("SELECT alvo, gerado_em FROM contextos ORDER BY alvo").all();
  }

  // ---------------- Batalha (SQL) ----------------

  function getBattlePlayers(tenantId, limit) {
    const rows = db.prepare(
      "SELECT username, nickname, avatar, tap_wins, coin_wins, total_taps, total_coins FROM batalha_players WHERE tenant_id = ?"
    ).all(tenantId);
    const fmt = (r) => ({ user: r.username, nickname: r.nickname, avatar: r.avatar, tap_wins: r.tap_wins, coin_wins: r.coin_wins, taps: r.total_taps, coins: r.total_coins });
    const data = rows.map(fmt);
    return {
      taps: data.filter(r => r.taps > 0).sort((a, b) => b.taps - a.taps).slice(0, limit || 5),
      coins: data.filter(r => r.coins > 0).sort((a, b) => b.coins - a.coins).slice(0, limit || 5),
    };
  }

  function resetBattle(tenantId) {
    for (const t of ["batalha_interactions", "batalha_rounds", "batalha_players"]) {
      db.prepare(`DELETE FROM ${t} WHERE tenant_id = ?`).run(tenantId);
    }
  }

  function localIsoWeekStart() {
    const d = new Date();
    const day = (d.getDay() + 6) % 7; // 0 = segunda (local)
    const s = new Date(d.getFullYear(), d.getMonth(), d.getDate() - day);
    const p = (n) => String(n).padStart(2, "0");
    return `${s.getFullYear()}-${p(s.getMonth() + 1)}-${p(s.getDate())} 00:00:00`;
  }

  function getBattleWeeklyWinners(tenantId, limit) {
    const iso = localIsoWeekStart();
    const rounds = db.prepare(
      `SELECT winner_tap_user, winner_tap_nickname, winner_tap_avatar, winner_coin_user, winner_coin_nickname, winner_coin_avatar
       FROM batalha_rounds WHERE tenant_id=? AND started_at>=? AND (winner_tap_user IS NOT NULL OR winner_coin_user IS NOT NULL)`
    ).all(tenantId, iso);
    const totals = {};
    for (const r of db.prepare(
      `SELECT username, nickname, avatar, SUM(taps) taps, SUM(coins) coins FROM batalha_interactions
       WHERE tenant_id=? AND round_id IN (SELECT id FROM batalha_rounds WHERE tenant_id=? AND started_at>=?)
       GROUP BY username`
    ).all(tenantId, tenantId, iso)) {
      totals[r.username] = { nickname: r.nickname, avatar: r.avatar, taps: r.taps, coins: r.coins };
    }
    const tw = {}, cw = {};
    for (const r of rounds) {
      if (r.winner_tap_user) { tw[r.winner_tap_user] = tw[r.winner_tap_user] || { nickname: r.winner_tap_nickname, avatar: r.winner_tap_avatar, wins: 0 }; tw[r.winner_tap_user].wins++; }
      if (r.winner_coin_user) { cw[r.winner_coin_user] = cw[r.winner_coin_user] || { nickname: r.winner_coin_nickname, avatar: r.winner_coin_avatar, wins: 0 }; cw[r.winner_coin_user].wins++; }
    }
    const mk = (map, totalKey) =>
      Object.entries(map).map(([u, w]) => ({
        user: u,
        nickname: w.nickname || (totals[u] && totals[u].nickname) || u,
        avatar: w.avatar || (totals[u] && totals[u].avatar) || "",
        wins: w.wins,
        total: (totals[u] && totals[u][totalKey]) || 0,
      })).sort((a, b) => b.wins - a.wins || b.total - a.total).slice(0, limit || 5);
    return { taps: mk(tw, "taps"), coins: mk(cw, "coins") };
  }

  // ---------------- Caça Palavras ----------------

  function recordCacaFound(tenantId, username, nickname, avatar, palavra) {
    if (!tenantId || !username) return;
    db.prepare(
      `INSERT INTO caca_palavras_encontradas (tenant_id, username, nickname, avatar, palavra)
       VALUES (?, ?, ?, ?, ?)`
    ).run(tenantId, username, nickname || username, avatar || "", palavra || "");
  }

  function getCacaWeekly(tenantId, limit) {
    const iso = localIsoWeekStart();
    const rows = db.prepare(
      `SELECT username, nickname, avatar, COUNT(*) cnt
       FROM caca_palavras_encontradas
       WHERE tenant_id = ? AND encontrada_em >= ?
       GROUP BY username
       ORDER BY cnt DESC
       LIMIT ?`
    ).all(tenantId, iso, limit || 10);
    return rows.map(r => ({
      user: r.username,
      nickname: r.nickname || r.username,
      avatar: r.avatar || "",
      words: r.cnt,
    }));
  }

  function getCacaTotal(tenantId) {
    return db.prepare("SELECT COUNT(*) c FROM caca_palavras_encontradas WHERE tenant_id = ?").get(tenantId).c;
  }

  function recordTresHit(tenantId, username, nickname, avatar, pontos, usouMultiplicador) {
    if (!tenantId || !username) return;
    db.prepare(
      `INSERT INTO tres_acertos (tenant_id, username, nickname, avatar, pontos, usou_multiplicador)
       VALUES (?, ?, ?, ?, ?, ?)`
    ).run(tenantId, username, nickname || username, avatar || "", pontos || 0, usouMultiplicador ? 1 : 0);
  }

  function getTresWeekly(tenantId, limit) {
    const iso = localIsoWeekStart();
    const rows = db.prepare(
      `SELECT username, nickname, avatar, SUM(pontos) pts, COUNT(*) acertos
       FROM tres_acertos
       WHERE tenant_id = ? AND criado_em >= ?
       GROUP BY username
       ORDER BY pts DESC
       LIMIT ?`
    ).all(tenantId, iso, limit || 10);
    return rows.map(r => ({
      user: r.username,
      nickname: r.nickname || r.username,
      avatar: r.avatar || "",
      pontos: r.pts || 0,
      acertos: r.acertos || 0,
    }));
  }

  function getVpetState(tenantId) {
    const row = db.prepare("SELECT state FROM vpet_state WHERE tenant_id = ?").get(tenantId);
    if (!row || !row.state) return null;
    try { return JSON.parse(row.state); } catch { return null; }
  }

  function saveVpetState(tenantId, state) {
    db.prepare(
      `INSERT INTO vpet_state (tenant_id, state, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(tenant_id) DO UPDATE SET state = excluded.state, updated_at = excluded.updated_at`
    ).run(tenantId, JSON.stringify(state || {}), Date.now());
  }


  function getBattleHistory(tenantId, opts) {
    const page = Math.max(1, parseInt(opts.page, 10) || 1);
    const pageSize = Math.max(1, Math.min(100, parseInt(opts.pageSize, 10) || 10));
    const search = String(opts.search || "").trim();
    let from = String(opts.from || "").trim();
    let to = String(opts.to || "").trim();
    if (from && !/T/.test(from)) from += "T00:00:00";
    if (to && !/T/.test(to)) to += "T23:59:59";
    const room = String(opts.room || "").trim();
    const where = ["tenant_id = ?"];
    const params = [tenantId];
    if (room) { where.push("room_id = ?"); params.push(room); }
    if (search) {
      where.push("(winner_tap_user LIKE ? OR winner_coin_user LIKE ? OR winner_tap_nickname LIKE ? OR winner_coin_nickname LIKE ?)");
      const s = `%${search}%`;
      params.push(s, s, s, s);
    }
    if (from) { where.push("started_at >= ?"); params.push(from); }
    if (to) { where.push("started_at <= ?"); params.push(to); }
    const w = where.join(" AND ");
    const total = db.prepare(`SELECT COUNT(*) c FROM batalha_rounds WHERE ${w}`).get(...params).c;
    const items = db.prepare(
      `SELECT id, room_id, started_at, duration_s, winner_tap_user, winner_tap_nickname, winner_tap_avatar,
              winner_coin_user, winner_coin_nickname, winner_coin_avatar, total_taps, total_coins
       FROM batalha_rounds WHERE ${w} ORDER BY id DESC LIMIT ? OFFSET ?`
    ).all(...params, pageSize, (page - 1) * pageSize);
    return { items, total, page, pageSize };
  }

  function getBattleLiveRanking(tenantId, roomId, limit) {
    const rows = db.prepare(
      `SELECT username, nickname, avatar, SUM(taps) taps, SUM(coins) coins FROM batalha_interactions
       WHERE tenant_id=? AND room_id=? GROUP BY username`
    ).all(tenantId, roomId);
    const fmt = (r) => ({ user: r.username, nickname: r.nickname || r.username, avatar: r.avatar || "", taps: r.taps || 0, coins: r.coins || 0 });
    const data = rows.map(fmt);
    const lim = limit || 10;
    return {
      taps: data.filter(r => r.taps > 0).sort((a, b) => b.taps - a.taps).slice(0, lim),
      coins: data.filter(r => r.coins > 0).sort((a, b) => b.coins - a.coins).slice(0, lim),
    };
  }

  function getBattleReport(tenantId, roomId) {
    const w = "tenant_id = ? AND room_id = ?";
    const rounds = db.prepare(`SELECT * FROM batalha_rounds WHERE ${w} ORDER BY id`).all(tenantId, roomId);
    const stats = db.prepare(
      `SELECT COUNT(DISTINCT username) users, SUM(taps) taps, SUM(coins) coins FROM batalha_interactions WHERE ${w}`
    ).get(tenantId, roomId);
    const tapWins = {}, coinWins = {};
    for (const r of rounds) {
      if (r.winner_tap_user) { tapWins[r.winner_tap_user] = tapWins[r.winner_tap_user] || { nickname: r.winner_tap_nickname, avatar: r.winner_tap_avatar, wins: 0 }; tapWins[r.winner_tap_user].wins++; }
      if (r.winner_coin_user) { coinWins[r.winner_coin_user] = coinWins[r.winner_coin_user] || { nickname: r.winner_coin_nickname, avatar: r.winner_coin_avatar, wins: 0 }; coinWins[r.winner_coin_user].wins++; }
    }
    const mk = (map) => Object.entries(map).map(([u, v]) => ({ user: u, nickname: v.nickname || u, avatar: v.avatar || "", wins: v.wins })).sort((a, b) => b.wins - a.wins).slice(0, 5);
    return {
      room_id: roomId,
      battles: rounds.length,
      users: stats.users || 0,
      total_taps: stats.taps || 0,
      total_coins: stats.coins || 0,
      top_tap_winners: mk(tapWins),
      top_coin_winners: mk(coinWins),
    };
  }

  return {
    getCordaConfig,
    saveCordaConfig,
    getDueloConfig,
    saveDueloConfig,
    saveActiveGameRecovery,
    getActiveGameRecovery,
    clearActiveGameRecovery,
    saveLiveLikesState,
    getLiveLikesState,
    saveActiveLiveConnection,
    clearActiveLiveConnection,
    hasActiveLiveConnection,
    listActiveLiveConnections,
    getTenantGiftConfig,
    saveTenantGiftConfig,
    getCacaConfig,
    saveCacaConfig,
    getTresGiftConfig,
    saveTresGiftConfig,
    getSoundAlerts,
    saveSoundAlert,
    getActionGifterMinLevel,
    saveActionGifterMinLevel,
    getTenantHistory,
    saveTenantHistory,
    getGames,
    getGamesPaged,
    getWeeklyWins,
    getLiveWins,
    getContexto,
    saveContexto,
    listContextos,
    getBattlePlayers,
    resetBattle,
    getBattleWeeklyWinners,
    recordCacaFound,
    getCacaWeekly,
    getCacaTotal,
    recordTresHit,
    getTresWeekly,
    getVpetState,
    saveVpetState,
    getBattleHistory,
    getBattleLiveRanking,
    getBattleReport,
  };
};
