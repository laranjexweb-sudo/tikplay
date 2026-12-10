"use strict";

// The root db module owns SQLite, DDL and seed timing.
module.exports = function createSoundLibraryDb(db) {
  function mapAsset(row) {
    if (!row) return null;
    let tags = [];
    try { tags = JSON.parse(row.tags_json || "[]"); } catch {}
    return {
      id: row.id, name: row.name, category: row.category, tags,
      description: row.description || "", storage_key: row.storage_key || "",
      public_url: row.public_url || "", mime_type: row.mime_type || "audio/mpeg",
      size_bytes: row.size_bytes == null ? null : Number(row.size_bytes),
      duration_ms: row.duration_ms == null ? null : Number(row.duration_ms),
      checksum_sha256: row.checksum_sha256 || "", license_name: row.license_name || "",
      license_url: row.license_url || "", source: row.source || "",
      commercial_use: !!row.commercial_use, status: row.status,
      created_by: row.created_by == null ? null : Number(row.created_by),
      updated_by: row.updated_by == null ? null : Number(row.updated_by),
      created_at: Number(row.created_at || 0), updated_at: Number(row.updated_at || 0),
      published_at: row.published_at == null ? null : Number(row.published_at),
    };
  }

  function getSoundLibraryAsset(id) {
    return mapAsset(db.prepare("SELECT * FROM sound_library_assets WHERE id=?").get(String(id || "")));
  }

  function listSoundLibraryAssets({ search = "", category = "", status = "published", page = 1, pageSize = 50, includeAllCategories = false } = {}) {
    const take = Math.max(1, Math.min(100, parseInt(pageSize, 10) || 50));
    const currentPage = Math.max(1, parseInt(page, 10) || 1);
    const clauses = [];
    const params = [];
    if (["draft", "published", "archived"].includes(status)) { clauses.push("status=?"); params.push(status); }
    else if (status === "all") { /* Explicit admin-only request for every status. */ }
    else { clauses.push("status='published'"); }
    if (category) { clauses.push("category=?"); params.push(String(category).slice(0, 80)); }
    if (search) {
      const term = `%${String(search).trim().slice(0, 100).replace(/[\\%_]/g, "\\$&")}%`;
      clauses.push("(name LIKE ? ESCAPE '\\' OR category LIKE ? ESCAPE '\\' OR tags_json LIKE ? ESCAPE '\\')");
      params.push(term, term, term);
    }
    const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
    const total = Number(db.prepare(`SELECT COUNT(*) AS count FROM sound_library_assets ${where}`).get(...params)?.count || 0);
    const rows = db.prepare(`SELECT * FROM sound_library_assets ${where} ORDER BY updated_at DESC,id LIMIT ? OFFSET ?`)
      .all(...params, take, (currentPage - 1) * take).map(mapAsset);
    const stats = db.prepare(`SELECT status,COUNT(*) AS count,COALESCE(SUM(size_bytes),0) AS bytes FROM sound_library_assets GROUP BY status`).all();
    const categories = db.prepare("SELECT category,COUNT(*) AS count FROM sound_library_assets " + (includeAllCategories ? "" : "WHERE status='published' ") + "GROUP BY category ORDER BY category COLLATE NOCASE").all();
    return { items: rows, total, page: currentPage, page_size: take, pages: Math.max(1, Math.ceil(total / take)), stats, categories };
  }

  function createSoundLibraryAsset(asset) {
    const now = Date.now();
    db.prepare(`INSERT INTO sound_library_assets
      (id,name,category,tags_json,description,storage_key,public_url,mime_type,size_bytes,duration_ms,checksum_sha256,
       license_name,license_url,source,commercial_use,status,created_by,updated_by,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'draft',?,?,?,?)`)
      .run(asset.id, asset.name, asset.category, JSON.stringify(asset.tags || []), asset.description || "",
        asset.storage_key, null, "audio/mpeg", asset.size_bytes, asset.duration_ms, asset.checksum_sha256,
        asset.license_name || "", asset.license_url || "", asset.source || "", asset.commercial_use ? 1 : 0,
        asset.created_by, asset.created_by, now, now);
    return getSoundLibraryAsset(asset.id);
  }

  function updateSoundLibraryAsset(id, fields) {
    const current = getSoundLibraryAsset(id);
    if (!current) return null;
    const next = {
      name: fields.name ?? current.name, category: fields.category ?? current.category,
      tags: fields.tags ?? current.tags, description: fields.description ?? current.description,
      license_name: fields.license_name ?? current.license_name, license_url: fields.license_url ?? current.license_url,
      source: fields.source ?? current.source,
      commercial_use: fields.commercial_use === undefined ? current.commercial_use : !!fields.commercial_use,
    };
    db.prepare(`UPDATE sound_library_assets SET name=?,category=?,tags_json=?,description=?,license_name=?,license_url=?,
      source=?,commercial_use=?,updated_by=?,updated_at=? WHERE id=?`)
      .run(next.name, next.category, JSON.stringify(next.tags), next.description, next.license_name,
        next.license_url, next.source, next.commercial_use ? 1 : 0, fields.actor_id, Date.now(), String(id));
    return getSoundLibraryAsset(id);
  }

  function replaceSoundLibraryAudio(id, audio) {
    const current = getSoundLibraryAsset(id);
    if (!current) return null;
    db.prepare(`UPDATE sound_library_assets SET storage_key=?,public_url=NULL,mime_type='audio/mpeg',size_bytes=?,
      duration_ms=?,checksum_sha256=?,updated_by=?,updated_at=? WHERE id=?`)
      .run(audio.storage_key, audio.size_bytes, audio.duration_ms, audio.checksum_sha256, audio.actor_id, Date.now(), String(id));
    return current.storage_key;
  }

  function getSoundLibraryReferences(id) {
    const asset = getSoundLibraryAsset(id);
    if (!asset) return [];
    const stableUrl = "/sound-library/" + encodeURIComponent(id) + "/audio";
    const needles = [stableUrl, asset.public_url].filter(Boolean).map((value) => "%" + value.replace(/[\\%_]/g, "\\$&") + "%");
    const rows = db.prepare("SELECT tenant_id,sound_alerts FROM tenant_gift_config WHERE " + needles.map(() => "sound_alerts LIKE ? ESCAPE '\\'").join(" OR ")).all(...needles);
    const references = [];
    for (const row of rows) {
      let config;
      try { config = JSON.parse(row.sound_alerts || "{}"); } catch { continue; }
      const alerts = config && typeof config === "object" ? config : {};
      for (const [gift, slots] of Object.entries(alerts)) {
        for (const slot of ["normal", "combo"]) {
          const entry = typeof slots === "string" ? (slot === "normal" ? slots : "") : slots && typeof slots === "object" ? slots[slot] : "";
          if (typeof entry === "string" && (entry.includes(stableUrl) || (asset.public_url && entry === asset.public_url))) {
            references.push({ tenant_id: Number(row.tenant_id), gift, slot });
          }
        }
      }
    }
    return references;
  }

  function setSoundLibraryStatus(id, status, actorId) {
    if (!(["published", "archived"].includes(status))) return null;
    const now = Date.now();
    const info = db.prepare(`UPDATE sound_library_assets SET status=?,updated_by=?,updated_at=?,
      published_at=CASE WHEN ?='published' THEN COALESCE(published_at,?) ELSE published_at END WHERE id=?`)
      .run(status, actorId, now, status, now, String(id));
    return info.changes ? getSoundLibraryAsset(id) : null;
  }

  function seedSoundLibraryAssets(assets = []) {
    const insert = db.prepare(`INSERT OR IGNORE INTO sound_library_assets
      (id,name,category,tags_json,description,public_url,mime_type,duration_ms,license_name,source,commercial_use,status,created_at,updated_at,published_at)
      VALUES (?,?,?,?,?,?, 'audio/mpeg',?,'','TikPlay legacy',0,'published',?,?,?)`);
    const seed = db.transaction((items) => {
      const now = Date.now();
      for (const item of items) insert.run(item.id, item.name, item.category, JSON.stringify(item.tags || []),
        item.description || "", item.public_url, item.duration_ms, now, now, now);
    });
    seed(assets);
  }

  return { getSoundLibraryAsset, listSoundLibraryAssets, createSoundLibraryAsset,
    updateSoundLibraryAsset, replaceSoundLibraryAudio, getSoundLibraryReferences, setSoundLibraryStatus, seedSoundLibraryAssets };
};
