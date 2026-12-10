"use strict";

// Structured logs, live interactions and viewer level persistence.
// The root db module owns SQLite and DDL.
module.exports = function createLogsInteractionsLevelsDb(db) {
  const LOG_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;   // 7 dias
  const LOG_MAX_ROWS_PER_TENANT = 20000;              // teto duro por streamer
  const LOG_PAGE_MAX = 200;                           // página máxima exposta

  function appendLogEntry(tenantId, sessionId, entry) {
    const stmt = db.prepare(`
      INSERT INTO log_entries
        (tenant_id, session_id, ts, category, level, game, event, source, code, trace_id, game_id, duration_ms, details, message)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    `);
    const r = stmt.run(
      tenantId, sessionId || null, entry.ts, entry.category || null, entry.level || null, entry.game || null,
      entry.event || null, entry.source || null, entry.code || null, entry.trace_id || null,
      entry.game_id || null, entry.duration_ms == null ? null : entry.duration_ms,
      entry.details || null, entry.message || "",
    );
    return {
      id: Number(r.lastInsertRowid),
      ts: entry.ts,
      session_id: sessionId || null,
      category: entry.category || null,
      level: entry.level || null,
      game: entry.game || null,
      event: entry.event || null,
      source: entry.source || null,
      code: entry.code || null,
      trace_id: entry.trace_id || null,
      game_id: entry.game_id || null,
      duration_ms: entry.duration_ms == null ? null : entry.duration_ms,
      details: entry.details || null,
      message: entry.message || "",
    };
  }

  function getLogEntries({ tenantId, before, since, limit, game, level, category, event, trace_id, session_id, game_id, source, code }) {
    const take = Math.min(Math.max(parseInt(limit, 10) || 100, 1), LOG_PAGE_MAX);
    const params = [];
    let where = "WHERE tenant_id = ?";
    params.push(tenantId);
    if (since) {
      params.push(Number(since));
      where += " AND ts >= ?";
    }
    if (before) {
      params.push(Number(before));
      where += " AND id < ?";
    }
    if (game) {
      params.push(String(game).slice(0, 32));
      where += " AND game = ?";
    }
    if (level) {
      params.push(String(level).slice(0, 16));
      where += " AND level = ?";
    }
    if (category) {
      params.push(String(category).slice(0, 24));
      where += " AND category = ?";
    }
    if (event) {
      params.push(String(event).slice(0, 96));
      where += " AND event = ?";
    }
    if (trace_id) {
      params.push(String(trace_id).slice(0, 128));
      where += " AND trace_id = ?";
    }
    if (session_id) {
      params.push(String(session_id).slice(0, 128));
      where += " AND session_id = ?";
    }
    if (game_id) {
      params.push(String(game_id).slice(0, 128));
      where += " AND game_id = ?";
    }
    if (source) {
      params.push(String(source).slice(0, 32));
      where += " AND source = ?";
    }
    if (code) {
      params.push(String(code).slice(0, 64));
      where += " AND code = ?";
    }
    params.push(take);
    const rows = db.prepare(`
      SELECT id, tenant_id, session_id, ts, category, level, game, event, source, code,
             trace_id, game_id, duration_ms, details, message
      FROM log_entries ${where}
      ORDER BY id DESC
      LIMIT ?
    `).all(...params);
    return rows.map((r) => ({
      id: r.id,
      tenant_id: r.tenant_id,
      session_id: r.session_id || null,
      ts: r.ts,
      timestamp: new Date(r.ts).toISOString(),
      category: r.category || null,
      level: r.level || null,
      game: r.game || null,
      event: r.event || null,
      source: r.source || null,
      code: r.code || null,
      trace_id: r.trace_id || null,
      game_id: r.game_id || null,
      duration_ms: r.duration_ms == null ? null : r.duration_ms,
      details: r.details || null,
      message: r.message || "",
      text: r.message || "",
    }));
  }

  function pruneLogEntries() {
    // Por idade (global) e por teto de volume (por tenant), mantendo os mais recentes.
    const cutoff = Date.now() - LOG_RETENTION_MS;
    db.prepare("DELETE FROM log_entries WHERE ts < ?").run(cutoff);
    const tenants = db.prepare("SELECT DISTINCT tenant_id FROM log_entries").all();
    for (const t of tenants) {
      db.prepare(`
        DELETE FROM log_entries
        WHERE tenant_id = ?
          AND id NOT IN (SELECT id FROM log_entries WHERE tenant_id = ? ORDER BY id DESC LIMIT ?)
      `).run(t.tenant_id, t.tenant_id, LOG_MAX_ROWS_PER_TENANT);
    }
  }

  function redactLegacyLogMessages(redactText) {
    const migrationName = "log_entries_sensitive_text_redaction_v1";
    if (db.prepare("SELECT 1 FROM app_schema_migrations WHERE name = ?").get(migrationName)) return 0;
    const rows = db.prepare(`
      SELECT id, message FROM log_entries
      WHERE message LIKE ? OR message LIKE ? OR message LIKE ? OR message LIKE ?
         OR message LIKE ? OR message LIKE ? OR message LIKE ?
         OR message LIKE ? OR message LIKE ? OR message LIKE ? OR message LIKE ?
    `).all(
      "%Palavra secreta:%", "%Palavra:%", "%Charada:%", "%palavra era %",
      "[3 Dicas] Dica %", "[3 Dicas]%acertou %", "[Guess]%", "[Access]%",
      "[TTS]%para:%", "[Bichinho] Streamer falou:%", "[CacaPalavras]%",
    );
    const update = db.prepare("UPDATE log_entries SET message = ? WHERE id = ?");
    let changed = 0;
    db.transaction(() => {
      for (const row of rows) {
        const safe = String(redactText(row.message) || "");
        if (safe !== row.message) {
          update.run(safe, row.id);
          changed++;
        }
      }
      db.prepare("INSERT INTO app_schema_migrations(name) VALUES (?)").run(migrationName);
    })();
    return changed;
  }

  function normalizeLegacyLogEntries(normalizeLog) {
    const migrationName = "log_entries_canonical_categories_v1";
    if (db.prepare("SELECT 1 FROM app_schema_migrations WHERE name = ?").get(migrationName)) return 0;
    const rows = db.prepare(`
      SELECT id, category, level, game, event, source, message
      FROM log_entries
    `).all();
    const update = db.prepare(`
      UPDATE log_entries SET category = ?, level = ?, game = ?, event = ?, source = ? WHERE id = ?
    `);
    let changed = 0;
    db.transaction(() => {
      for (const row of rows) {
        const item = { text: row.message || "", level: row.level, game: row.game,
          event: row.event, source: row.source };
        if (row.category && row.category !== "system") item.category = row.category;
        const normalized = normalizeLog(item);
        const next = {
          category: normalized.category || "system",
          level: normalized.level || "unknown",
          game: normalized.game || null,
          event: row.event || normalized.event || "legacy.message",
          source: row.source || "legacy",
        };
        if (next.category !== (row.category || null) || next.level !== (row.level || null) ||
            next.game !== (row.game || null) || next.event !== (row.event || null) || next.source !== (row.source || null)) {
          update.run(next.category, next.level, next.game, next.event, next.source, row.id);
          changed++;
        }
      }
      db.prepare("INSERT INTO app_schema_migrations(name) VALUES (?)").run(migrationName);
    })();
    return changed;
  }

  // ---------------- Interações por live (relatórios) ----------------

  // Abre/reaproveita a sessão da sala atual e encerra a sessão anterior de outra sala.
  function openLiveSession({ tenant_id, room_id, engine = "", username = "", ts }) {
    const t = Number(ts) || Date.now();
    const rid = String(room_id || "");
    db.prepare("UPDATE live_sessions SET ended_at = ? WHERE tenant_id = ? AND ended_at IS NULL AND room_id <> ?")
      .run(t, tenant_id, rid);
    const existing = db.prepare("SELECT id, ended_at FROM live_sessions WHERE tenant_id = ? AND room_id = ?").get(tenant_id, rid);
    if (existing) {
      // Reconexão na MESMA sala: reabre se estava encerrada, preservando started_at.
      if (existing.ended_at) db.prepare("UPDATE live_sessions SET ended_at = NULL WHERE id = ?").run(existing.id);
      return existing.id;
    }
    const info = db.prepare(
      "INSERT INTO live_sessions (tenant_id, room_id, engine, username, started_at, ended_at) VALUES (?,?,?,?,?,NULL)"
    ).run(tenant_id, rid, String(engine || ""), String(username || ""), t);
    return Number(info.lastInsertRowid);
  }

  function getLiveSessions(tenantId, { from, to, limit } = {}) {
    const where = ["tenant_id = ?"];
    const args = [tenantId];
    if (from != null) { where.push("started_at >= ?"); args.push(from); }
    if (to != null) { where.push("started_at <= ?"); args.push(to); }
    const lim = Math.max(1, Math.min(500, parseInt(limit, 10) || 100));
    args.push(lim);
    return db.prepare(
      `SELECT id, room_id, engine, username, started_at, ended_at FROM live_sessions
       WHERE ${where.join(" AND ")} ORDER BY started_at DESC LIMIT ?`
    ).all(...args);
  }

  // Ingestão em lote: detalhe + agregados por (tenant, sala, minuto, tipo, usuário).
  // Deduplica por event_id (quando presente) via índice único parcial + INSERT OR IGNORE.
  // Os agregados contam SOMENTE as linhas efetivamente inseridas (duplicatas não inflam).
  function insertInteractionsBatch(items) {
    const ins = db.prepare(
      `INSERT OR IGNORE INTO interactions
         (tenant_id, room_id, session_id, ts, type, user_id, username, nickname, avatar, value, meta, event_id)
       VALUES (@tenant_id, @room_id, @session_id, @ts, @type, @user_id, @username, @nickname, @avatar, @value, @meta, @event_id)`
    );
    const agg = db.prepare(
      `INSERT INTO interaction_aggregates (tenant_id, room_id, bucket_minute, type, user_id, count, value_sum)
       VALUES (@tenant_id, @room_id, @bucket_minute, @type, @user_id, @count, @value_sum)
       ON CONFLICT(tenant_id, room_id, bucket_minute, type, user_id)
       DO UPDATE SET count = count + excluded.count, value_sum = value_sum + excluded.value_sum`
    );
    const tx = db.transaction((rows) => {
      let inserted = 0;
      const aggs = new Map();
      for (const r of rows) {
        const info = ins.run(r);
        if (!info.changes) continue; // duplicado por event_id
        inserted++;
        const bk = Math.floor((Number(r.ts) || 0) / 60000) * 60000;
        const key = `${r.room_id}|${bk}|${r.type}|${r.user_id}`;
        const a = aggs.get(key) || {
          tenant_id: r.tenant_id, room_id: r.room_id, bucket_minute: bk,
          type: r.type, user_id: r.user_id, count: 0, value_sum: 0,
        };
        a.count += 1;
        a.value_sum += Number(r.value) || 0;
        aggs.set(key, a);
      }
      for (const a of aggs.values()) agg.run(a);
      return inserted;
    });
    return tx(items || []);
  }

  function pruneInteractions({ detailCutoff, commentTextCutoff, aggCutoff }) {
    const delDetail = db.prepare("DELETE FROM interactions WHERE ts < ?").run(detailCutoff);
    const clearComments = db.prepare(
      "UPDATE interactions SET meta = '' WHERE type = 'comment' AND ts < ? AND meta <> ''"
    ).run(commentTextCutoff);
    const delAgg = db.prepare("DELETE FROM interaction_aggregates WHERE bucket_minute < ?").run(aggCutoff);
    return { detail: delDetail.changes, comments: clearComments.changes, aggregates: delAgg.changes };
  }

  function queryInteractions({ tenantId, from, to, room_id, type, cursor, limit } = {}) {
    const where = ["tenant_id = ?"];
    const args = [tenantId];
    if (from != null) { where.push("ts >= ?"); args.push(from); }
    if (to != null) { where.push("ts <= ?"); args.push(to); }
    if (room_id) { where.push("room_id = ?"); args.push(String(room_id)); }
    if (type) { where.push("type = ?"); args.push(String(type)); }
    if (cursor != null) { where.push("id < ?"); args.push(Number(cursor)); }
    const lim = Math.max(1, Math.min(200, parseInt(limit, 10) || 50));
    args.push(lim);
    const rows = db.prepare(
      `SELECT id, room_id, session_id, ts, type, user_id, username, nickname, avatar, value, meta
       FROM interactions WHERE ${where.join(" AND ")} ORDER BY id DESC LIMIT ?`
    ).all(...args);
    const next_cursor = rows.length === lim ? rows[rows.length - 1].id : null;
    return { events: rows, next_cursor };
  }

  // Resumo por tipo usando agregados (rápido), mais pessoas únicas no período.
  function summaryInteractions({ tenantId, from, to, room_id } = {}) {
    const where = ["tenant_id = ?"];
    const args = [tenantId];
    if (from != null) { where.push("bucket_minute >= ?"); args.push(bucketFloorMinute(from)); }
    if (to != null) { where.push("bucket_minute <= ?"); args.push(bucketFloorMinute(to)); }
    if (room_id) { where.push("room_id = ?"); args.push(String(room_id)); }
    const w = where.join(" AND ");
    const byType = db.prepare(
      `SELECT type, SUM(count) AS count, SUM(value_sum) AS value_sum
       FROM interaction_aggregates WHERE ${w} GROUP BY type`
    ).all(...args);
    const uniq = db.prepare(
      `SELECT COUNT(DISTINCT user_id) AS people FROM interaction_aggregates WHERE ${w} AND user_id <> ''`
    ).get(...args);
    const totals = {};
    let events = 0;
    for (const r of byType) {
      totals[r.type] = { count: r.count || 0, value_sum: r.value_sum || 0 };
      events += r.count || 0;
    }
    return { from: from ?? null, to: to ?? null, room_id: room_id || null, events, people: uniq.people || 0, by_type: totals };
  }

  function seriesInteractions({ tenantId, from, to, room_id, type, bucketMs = 60000 } = {}) {
    const where = ["tenant_id = ?"];
    const args = [tenantId];
    if (from != null) { where.push("bucket_minute >= ?"); args.push(bucketFloorMinute(from)); }
    if (to != null) { where.push("bucket_minute <= ?"); args.push(bucketFloorMinute(to)); }
    if (room_id) { where.push("room_id = ?"); args.push(String(room_id)); }
    if (type) { where.push("type = ?"); args.push(String(type)); }
    const step = Math.max(60000, parseInt(bucketMs, 10) || 60000);
    const rows = db.prepare(
      `SELECT bucket_minute, type, SUM(count) AS count, SUM(value_sum) AS value_sum
       FROM interaction_aggregates WHERE ${where.join(" AND ")}
       GROUP BY bucket_minute, type ORDER BY bucket_minute ASC`
    ).all(...args);
    const buckets = new Map();
    for (const r of rows) {
      const b = Math.floor(r.bucket_minute / step) * step;
      let entry = buckets.get(b);
      if (!entry) { entry = { t: b, by_type: {}, count: 0, value_sum: 0 }; buckets.set(b, entry); }
      entry.by_type[r.type] = { count: r.count || 0, value_sum: r.value_sum || 0 };
      entry.count += r.count || 0;
      entry.value_sum += r.value_sum || 0;
    }
    return { bucket_ms: step, points: [...buckets.values()].sort((a, b) => a.t - b.t) };
  }

  // Ranking de participantes (por contagem total, ou por valor quando type é gift).
  function rankingInteractions({ tenantId, from, to, room_id, type, limit } = {}) {
    const where = ["tenant_id = ?", "user_id <> ''"];
    const args = [tenantId];
    if (from != null) { where.push("bucket_minute >= ?"); args.push(bucketFloorMinute(from)); }
    if (to != null) { where.push("bucket_minute <= ?"); args.push(bucketFloorMinute(to)); }
    if (room_id) { where.push("room_id = ?"); args.push(String(room_id)); }
    if (type) { where.push("type = ?"); args.push(String(type)); }
    const lim = Math.max(1, Math.min(200, parseInt(limit, 10) || 20));
    const order = type === "gift" ? "value_sum" : "count";
    args.push(lim);
    const rows = db.prepare(
      `SELECT user_id, SUM(count) AS count, SUM(value_sum) AS value_sum
       FROM interaction_aggregates WHERE ${where.join(" AND ")}
       GROUP BY user_id ORDER BY ${order} DESC, user_id ASC LIMIT ?`
    ).all(...args);
    return { ranking: rows };
  }

  function bucketFloorMinute(ts) {
    const n = Number(ts) || 0;
    return Math.floor(n / 60000) * 60000;
  }

  // ---------------- Níveis por usuário (presenteador / fã-clube) ----------------

  function getViewerLevel(tenantId, userId) {
    return db.prepare("SELECT * FROM viewer_levels WHERE tenant_id = ? AND user_id = ?").get(tenantId, String(userId)) || null;
  }

  function getLiveViewerLevel(tenantId, roomId, userId) {
    return db.prepare(
      "SELECT * FROM live_viewer_levels WHERE tenant_id = ? AND room_id = ? AND user_id = ?"
    ).get(tenantId, String(roomId), String(userId)) || null;
  }

  function upsertViewerLevel({ tenant_id, user_id, nickname = "", avatar = "", gifter_level = 0, gifter_grade = "", fan_club_level = 0, fan_club_name = "", ts }) {
    const t = Number(ts) || Date.now();
    db.prepare(`
      INSERT INTO viewer_levels (tenant_id, user_id, nickname, avatar, gifter_level, gifter_grade, fan_club_level, fan_club_name, updated_at)
      VALUES (@tenant_id, @user_id, @nickname, @avatar, @gifter_level, @gifter_grade, @fan_club_level, @fan_club_name, @ts)
      ON CONFLICT(tenant_id, user_id) DO UPDATE SET
        nickname = CASE WHEN excluded.nickname <> '' THEN excluded.nickname ELSE nickname END,
        avatar = CASE WHEN excluded.avatar <> '' THEN excluded.avatar ELSE avatar END,
        gifter_level = excluded.gifter_level,
        gifter_grade = CASE WHEN excluded.gifter_grade <> '' THEN excluded.gifter_grade ELSE gifter_grade END,
        fan_club_level = excluded.fan_club_level,
        fan_club_name = CASE WHEN excluded.fan_club_name <> '' THEN excluded.fan_club_name ELSE fan_club_name END,
        updated_at = excluded.updated_at
    `).run({
      tenant_id, user_id: String(user_id), nickname: String(nickname || ""), avatar: String(avatar || ""),
      gifter_level: Number(gifter_level) || 0, gifter_grade: String(gifter_grade || ""),
      fan_club_level: Number(fan_club_level) || 0, fan_club_name: String(fan_club_name || ""), ts: t,
    });
  }

  function upsertLiveViewerLevel({ tenant_id, room_id, user_id, nickname = "", avatar = "", gifter_level = 0, fan_club_level = 0, ts }) {
    const t = Number(ts) || Date.now();
    db.prepare(`
      INSERT INTO live_viewer_levels (tenant_id, room_id, user_id, nickname, avatar, gifter_level, fan_club_level, created_at, updated_at)
      VALUES (@tenant_id, @room_id, @user_id, @nickname, @avatar, @gifter_level, @fan_club_level, @ts, @ts)
      ON CONFLICT(tenant_id, room_id, user_id) DO UPDATE SET
        nickname = CASE WHEN excluded.nickname <> '' THEN excluded.nickname ELSE nickname END,
        avatar = CASE WHEN excluded.avatar <> '' THEN excluded.avatar ELSE avatar END,
        gifter_level = excluded.gifter_level,
        fan_club_level = excluded.fan_club_level,
        updated_at = excluded.updated_at
    `).run({
      tenant_id, room_id: String(room_id), user_id: String(user_id), nickname: String(nickname || ""),
      avatar: String(avatar || ""), gifter_level: Number(gifter_level) || 0, fan_club_level: Number(fan_club_level) || 0, ts: t,
    });
  }

  // Níveis atuais para uma sala (ou globais) — para overlay/tela de níveis.
  function listViewerLevels(tenantId, { room_id, limit } = {}) {
    const lim = Math.max(1, Math.min(500, parseInt(limit, 10) || 100));
    if (room_id) {
      return db.prepare(`
        SELECT user_id, nickname, avatar, gifter_level, fan_club_level, updated_at
        FROM live_viewer_levels WHERE tenant_id = ? AND room_id = ?
        ORDER BY updated_at DESC LIMIT ?
      `).all(tenantId, String(room_id), lim);
    }
    return db.prepare(`
      SELECT user_id, nickname, avatar, gifter_level, gifter_grade, fan_club_level, fan_club_name, updated_at
      FROM viewer_levels WHERE tenant_id = ? ORDER BY updated_at DESC LIMIT ?
    `).all(tenantId, lim);
  }

  // ---------------- Subidas de nível (level_ups) ----------------

  // Insere uma subida. Deduplica por (tenant, sala, usuário, eixo, nível alcançado)
  // e por event_id (quando houver). Retorna true se foi inserida (nova) e false se
  // já existia (evento atrasado / reenvio / reinício do processo).
  function insertLevelUp({ tenant_id, room_id = "", session_id = null, user_id = "", username = "", nickname = "", avatar = "", axis, level_before = null, level_after, event_id = "", ts }) {
    const info = db.prepare(`
      INSERT OR IGNORE INTO level_ups
        (tenant_id, room_id, session_id, user_id, username, nickname, avatar, axis, level_before, level_after, event_id, ts)
      VALUES (@tenant_id, @room_id, @session_id, @user_id, @username, @nickname, @avatar, @axis, @level_before, @level_after, @event_id, @ts)
    `).run({
      tenant_id, room_id: String(room_id || ""), session_id: session_id || null,
      user_id: String(user_id || ""), username: String(username || ""), nickname: String(nickname || ""),
      avatar: String(avatar || ""), axis: String(axis || ""),
      level_before: level_before != null ? Number(level_before) : null,
      level_after: Number(level_after) || 0,
      event_id: String(event_id || ""), ts: Number(ts) || Date.now(),
    });
    return info.changes > 0;
  }

  function _levelUpToEvent(r) {
    return {
      id: r.id,
      room_id: r.room_id,
      session_id: r.session_id,
      ts: r.ts,
      type: "level_up",
      user_id: r.user_id,
      username: r.username,
      nickname: r.nickname,
      avatar: r.avatar,
      axis: r.axis,
      value: r.level_after,
      before: r.level_before,
      after: r.level_after,
      event_id: r.event_id,
      meta: { axis: r.axis, before: r.level_before, after: r.level_after },
    };
  }

  function queryLevelUps({ tenantId, from, to, room_id, axis, cursor, limit } = {}) {
    const where = ["tenant_id = ?"];
    const args = [tenantId];
    if (from != null) { where.push("ts >= ?"); args.push(from); }
    if (to != null) { where.push("ts <= ?"); args.push(to); }
    if (room_id) { where.push("room_id = ?"); args.push(String(room_id)); }
    if (axis) { where.push("axis = ?"); args.push(String(axis)); }
    if (cursor != null) { where.push("id < ?"); args.push(Number(cursor)); }
    const lim = Math.max(1, Math.min(200, parseInt(limit, 10) || 50));
    args.push(lim);
    const rows = db.prepare(
      `SELECT * FROM level_ups WHERE ${where.join(" AND ")} ORDER BY id DESC LIMIT ?`
    ).all(...args);
    const next_cursor = rows.length === lim ? rows[rows.length - 1].id : null;
    return { events: rows.map(_levelUpToEvent), next_cursor };
  }

  // Contagens por eixo (independentes da retenção curta dos detalhes).
  function summarizeLevelUps({ tenantId, from, to, room_id } = {}) {
    const where = ["tenant_id = ?"];
    const args = [tenantId];
    if (from != null) { where.push("ts >= ?"); args.push(from); }
    if (to != null) { where.push("ts <= ?"); args.push(to); }
    if (room_id) { where.push("room_id = ?"); args.push(String(room_id)); }
    const rows = db.prepare(
      `SELECT axis, COUNT(*) AS count FROM level_ups WHERE ${where.join(" AND ")} GROUP BY axis`
    ).all(...args);
    const by_axis = {};
    let total = 0;
    for (const r of rows) { by_axis[r.axis] = r.count; total += r.count; }
    return { total, gifter: by_axis.gifter || 0, fanclub: by_axis.fanclub || 0, by_axis };
  }

  function pruneLevelUps(cutoff) {
    return db.prepare("DELETE FROM level_ups WHERE ts < ?").run(Number(cutoff) || 0).changes;
  }

  return {
    LOG_RETENTION_MS,
    LOG_MAX_ROWS_PER_TENANT,
    LOG_PAGE_MAX,
    appendLogEntry,
    getLogEntries,
    pruneLogEntries,
    redactLegacyLogMessages,
    normalizeLegacyLogEntries,
    openLiveSession,
    getLiveSessions,
    insertInteractionsBatch,
    pruneInteractions,
    queryInteractions,
    summaryInteractions,
    seriesInteractions,
    rankingInteractions,
    bucketFloorMinute,
    getViewerLevel,
    getLiveViewerLevel,
    upsertViewerLevel,
    upsertLiveViewerLevel,
    listViewerLevels,
    insertLevelUp,
    queryLevelUps,
    summarizeLevelUps,
    pruneLevelUps,
  };
};
