"use strict";

// Word catalog, usage cycles, banned words and gift catalog persistence.
// The root db module owns SQLite/DDL and injects the canonical word normalizer.
module.exports = function createWordCatalogGiftsDb({ db, normalizeCatalogWord }) {
  // Palavras banidas (global, gerenciadas pelo admin super)
  function getBannedWords() {
    const rows = db.prepare("SELECT word FROM banned_words ORDER BY word").all();
    return rows.map(r => r.word);
  }

  function saveBannedWords(words) {
    const clean = (Array.isArray(words) ? words : [])
      .map(w => String(w || "").trim())
      .filter(Boolean);
    const run = db.transaction((list) => {
      db.prepare("DELETE FROM banned_words").run();
      const ins = db.prepare("INSERT OR IGNORE INTO banned_words (word) VALUES (?)");
      for (const w of list) ins.run(w);
    });
    run(clean);
    return clean;
  }

  const WORD_STATUSES = ['active', 'review', 'inactive'];
  function listWordCatalog({ search = '', status = '', page = 1, pageSize = 50 } = {}) {
    const where = [], params = [];
    if (search) { where.push('word LIKE ?'); params.push(`%${search}%`); }
    if (WORD_STATUSES.includes(status)) { where.push('status=?'); params.push(status); }
    const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const total = db.prepare(`SELECT COUNT(*) count FROM word_catalog ${clause}`).get(...params).count;
    const rows = db.prepare(`SELECT id,word,word_key,status,source,created_at,updated_at
      FROM word_catalog ${clause} ORDER BY word COLLATE NOCASE,id LIMIT ? OFFSET ?`)
      .all(...params, pageSize, (page - 1) * pageSize);
    const summary = db.prepare(`SELECT COUNT(*) total,SUM(status='active') active,SUM(status='review') review,
      SUM(status='inactive') inactive FROM word_catalog`).get();
    summary.eligible = getWordCatalogEligibleStats().eligible;
    const banned = new Set(getBannedWords().map(normalizeCatalogWord));
    return { items: rows.map(row => ({ ...row, banned: banned.has(row.word_key) })), total, page, page_size: pageSize,
      pages: Math.ceil(total / pageSize), summary: Object.fromEntries(Object.entries(summary).map(([k,v]) => [k, Number(v || 0)])),
      statuses: WORD_STATUSES };
  }

  function importWordCatalogWords(items) {
    const insert = db.prepare(`INSERT OR IGNORE INTO word_catalog(word,word_key,category,difficulty,status,source)
      VALUES(@word,@word_key,@category,@difficulty,@status,'import')`);
    const run = db.transaction((list) => {
      let inserted = 0;
      for (const item of list) inserted += insert.run(item).changes;
      return inserted;
    });
    return run(items);
  }

  function updateWordCatalogWord(id, { status }) {
    return db.transaction(() => {
      const current = db.prepare('SELECT * FROM word_catalog WHERE id=?').get(id);
      if (!current) return null;
      if (current.status === 'active' && status !== 'active' &&
          db.prepare("SELECT COUNT(*) count FROM word_catalog WHERE status='active'").get().count <= 1) {
        const error = new Error('LAST_ACTIVE_WORD'); error.code = 'LAST_ACTIVE_WORD'; throw error;
      }
      db.prepare('UPDATE word_catalog SET status=?,updated_at=datetime(\'now\') WHERE id=?')
        .run(status, id);
      return db.prepare('SELECT id,word,word_key,category,status,source,created_at,updated_at FROM word_catalog WHERE id=?').get(id);
    })();
  }

  function getWordDrawSettings(tenantId) {
    return {};
  }

  function saveWordDrawSettings(tenantId) {
    db.prepare(`INSERT INTO word_draw_settings(tenant_id,categories,difficulties,updated_at) VALUES(?,?,?,datetime('now'))
      ON CONFLICT(tenant_id) DO UPDATE SET categories=excluded.categories,difficulties=excluded.difficulties,updated_at=excluded.updated_at`)
      .run(tenantId, '[]', '[]');
    return getWordDrawSettings(tenantId);
  }

  function listWordUsageStreamers() {
    const streamers = db.prepare(`SELECT u.id tenant_id,u.name,u.email,u.tiktok_username,
      COALESCE(c.current_cycle,1) current_cycle,
      COALESCE((SELECT COUNT(*) FROM word_usage w WHERE w.tenant_id=u.id AND w.cycle_id=COALESCE(c.current_cycle,1)),0) used_in_cycle,
      COALESCE((SELECT COUNT(*) FROM word_usage w WHERE w.tenant_id=u.id),0) total_used
      FROM users u LEFT JOIN word_cycles c ON c.tenant_id=u.id ORDER BY u.name COLLATE NOCASE,u.id`).all();
    const banned = new Set(getBannedWords().map(normalizeCatalogWord));
    const eligible = db.prepare("SELECT word_key FROM word_catalog WHERE status='active'").all()
      .filter(word => !banned.has(word.word_key));
    const usedRows = db.prepare('SELECT tenant_id,cycle_id,word_key FROM word_usage').all();
    const usedByStreamer = new Map();
    for (const row of usedRows) {
      const key = `${row.tenant_id}:${row.cycle_id}`;
      if (!usedByStreamer.has(key)) usedByStreamer.set(key, new Set());
      usedByStreamer.get(key).add(row.word_key);
    }
    return streamers.map(streamer => {
      const pool = eligible;
      const key = `${streamer.tenant_id}:${streamer.current_cycle}`;
      const used = usedByStreamer.get(key) || new Set();
      return { ...streamer, used_in_cycle: pool.filter(word => used.has(word.word_key)).length, eligible_count: pool.length,
        remaining_in_cycle: pool.filter(word => !used.has(word.word_key)).length };
    });
  }

  function listWordUsageEntries({ tenantId = null, search = '', page = 1, pageSize = 50 } = {}) {
    const where = [], params = [];
    if (Number.isInteger(tenantId)) { where.push('w.tenant_id=?'); params.push(tenantId); }
    if (search) { where.push('(w.word LIKE ? OR u.name LIKE ? OR u.tiktok_username LIKE ?)'); params.push(`%${search}%`, `%${search}%`, `%${search}%`); }
    const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const total = db.prepare(`SELECT COUNT(*) count FROM word_usage w LEFT JOIN users u ON u.id=w.tenant_id ${clause}`).get(...params).count;
    const rows = db.prepare(`SELECT w.tenant_id,w.cycle_id,w.game_id,w.game_type,w.word,w.used_at,w.source,
      COALESCE(u.name,'') streamer_name,COALESCE(u.tiktok_username,'') tiktok_username
      FROM word_usage w LEFT JOIN users u ON u.id=w.tenant_id ${clause}
      ORDER BY w.used_at DESC,w.tenant_id LIMIT ? OFFSET ?`).all(...params, pageSize, (page-1)*pageSize);
    return { items: rows, total, page, page_size: pageSize, pages: Math.ceil(total / pageSize) };
  }

  function getWordCatalogEligibleStats() {
    const rows = db.prepare("SELECT word_key,status FROM word_catalog").all();
    const banned = new Set(getBannedWords().map(normalizeCatalogWord));
    const eligible = rows.filter(row => row.status === 'active' && !banned.has(row.word_key)).length;
    return { total: rows.length, active: rows.filter(row => row.status === 'active').length, eligible };
  }

  function resetWordUsageCycle(tenantId) {
    return db.transaction(() => {
      const row = db.prepare('SELECT current_cycle FROM word_cycles WHERE tenant_id=?').get(tenantId);
      const legacy = db.prepare('SELECT played_words FROM tenant_history WHERE tenant_id=?').get(tenantId);
      let oldWords = [];
      try { const parsed = JSON.parse(legacy?.played_words || '[]'); oldWords = Array.isArray(parsed) ? parsed : []; } catch {}
      const previous = row ? row.current_cycle : (oldWords.length ? 1 : 0);
      const next = previous + 1;
      if (!db.prepare('SELECT 1 FROM word_cycle_migrations WHERE tenant_id=?').get(tenantId)) {
        const insertLegacy = db.prepare("INSERT OR IGNORE INTO word_usage(tenant_id,cycle_id,word_key,word,source) VALUES(?,?,?,?,'legacy')");
        for (const word of oldWords) if (typeof word === 'string' && word.trim())
          insertLegacy.run(tenantId, Math.max(1, previous), normalizeCatalogWord(word), word.trim());
        db.prepare('INSERT OR IGNORE INTO word_cycle_migrations(tenant_id) VALUES(?)').run(tenantId);
      }
      db.prepare(`INSERT INTO word_cycles(tenant_id,current_cycle,updated_at) VALUES(?,?,datetime('now'))
        ON CONFLICT(tenant_id) DO UPDATE SET current_cycle=excluded.current_cycle,updated_at=excluded.updated_at`)
        .run(tenantId, next);
      db.prepare("UPDATE tenant_history SET played_words='[]' WHERE tenant_id=?").run(tenantId);
      return { previous_cycle: previous, current_cycle: next };
    })();
  }

  // ---------------- Catálogo de gifts (sincronizado) ----------------
  // Leitura no node; a ESCRITA é feita exclusivamente pelo python (python/sync_gifts.py),
  // evitando dois escritores concorrentes no mesmo SQLite.

  function getGifts(opts = {}) {
    const onlyActive = opts.onlyActive !== false; // default: só ativos
    const sql = onlyActive
      ? "SELECT gid, id, name, name_pt, diamond_count, icon_url, icon_local, status, first_seen, last_seen FROM gifts WHERE status = 'active' ORDER BY diamond_count, name"
      : "SELECT gid, id, name, name_pt, diamond_count, icon_url, icon_local, status, first_seen, last_seen FROM gifts ORDER BY diamond_count, name";
    return db.prepare(sql).all();
  }

  function getGiftById(id) {
    if (id === null || id === undefined || String(id).trim() === "") return null;
    return db.prepare("SELECT gid, id, name, name_pt, diamond_count, icon_url, icon_local, status FROM gifts WHERE id = ?").get(String(id).trim()) || null;
  }

  function getGiftByName(name) {
    const n = String(name || "").trim();
    if (!n) return null;
    return db.prepare("SELECT gid, id, name, name_pt, diamond_count, icon_url, icon_local, status FROM gifts WHERE lower(name) = lower(?) OR (name_pt IS NOT NULL AND lower(name_pt) = lower(?)) LIMIT 1").get(n, n) || null;
  }

  // Resolve uma referência (ID ou nome EN/PT) para o ID canônico. Retorna "" se não achar.
  function resolveGiftId(ref) {
    const r = String(ref || "").trim();
    if (!r) return "";
    const byId = getGiftById(r);
    if (byId && byId.id) return String(byId.id);
    const byName = getGiftByName(r);
    if (byName && byName.id) return String(byName.id);
    return "";
  }

  function getGiftMeta() {
    const row = db.prepare("SELECT last_sync, last_sync_result FROM gift_meta WHERE id = 1").get();
    return row || { last_sync: 0, last_sync_result: "" };
  }

  // Derivados (compat) — usados por /api/gift-tags e /api/gift-image-map.
  function getGiftTagsDerived() {
    const rows = db.prepare("SELECT name, diamond_count FROM gifts WHERE status = 'active' AND name <> '' ORDER BY diamond_count, name").all();
    return rows.map(r => ({ name: r.name, diamond_count: r.diamond_count }));
  }

  function getGiftImageMapDerived() {
    // Mapa composto: `name -> arquivo` e `id -> arquivo` (páginas públicas podem receber ID ou nome).
    const rows = db.prepare("SELECT id, name, icon_local FROM gifts WHERE status = 'active' AND icon_local <> '' AND name <> ''").all();
    const out = {};
    for (const r of rows) {
      if (r.name) out[r.name] = r.icon_local;
      if (r.id) out[r.id] = r.icon_local;
    }
    return out;
  }

  return {
    WORD_STATUSES,
    getBannedWords,
    saveBannedWords,
    listWordCatalog,
    importWordCatalogWords,
    updateWordCatalogWord,
    getWordDrawSettings,
    saveWordDrawSettings,
    listWordUsageStreamers,
    listWordUsageEntries,
    getWordCatalogEligibleStats,
    resetWordUsageCycle,
    getGifts,
    getGiftById,
    getGiftByName,
    resolveGiftId,
    getGiftMeta,
    getGiftTagsDerived,
    getGiftImageMapDerived,
  };
};
