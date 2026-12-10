"use strict";

const crypto = require("crypto");

module.exports = function registerAdminSoundLibraryRoutes(app, { db, auth, fs, path, multer, log }) {
  const soundLibrary = require("../lib/sound-library");
  const storageDir = path.join(__dirname, "..", "data", "sound-library");
  const tempDir = path.join(storageDir, ".tmp");
  const MAX_BYTES = 8 * 1024 * 1024;
  const MAX_DURATION_SECONDS = 30;
  fs.mkdirSync(tempDir, { recursive: true });

  const upload = multer({
    storage: multer.diskStorage({
      destination: (_req, _file, callback) => callback(null, tempDir),
      filename: (_req, _file, callback) => callback(null, `${crypto.randomUUID()}.upload`),
    }),
    limits: { fileSize: MAX_BYTES, files: 1 },
    fileFilter: (_req, file, callback) => {
      if (!/\.mp3$/i.test(file.originalname || "")) return callback(new Error("AUDIO_FORMAT_INVALID"));
      callback(null, true);
    },
  });

  const report = (req, event, level, message, details = {}, code) => {
    if (typeof log !== "function") return;
    log({ category: level === "error" ? "error" : level === "warning" ? "notice" : "diagnostic",
      level, event, source: "node", message, code, trace_id: crypto.randomUUID(),
      details: { actor_id: req.user?.id, ...details } });
  };
  const removeFile = (filePath) => {
    if (!filePath) return;
    const resolved = path.resolve(filePath);
    if (!resolved.startsWith(path.resolve(storageDir) + path.sep)) return;
    try { if (fs.existsSync(resolved)) fs.unlinkSync(resolved); } catch {}
  };
  const publicAsset = (asset) => ({ ...asset, audio_url: soundLibrary.audioUrl(asset) });

  function uploadFile(field = "file") {
    const middleware = upload.single(field);
    return (req, res, next) => middleware(req, res, (error) => {
      if (!error) return next();
      const code = error.code === "LIMIT_FILE_SIZE" ? "AUDIO_SIZE_LIMIT"
        : error.message === "AUDIO_FORMAT_INVALID" ? "AUDIO_FORMAT_INVALID" : "AUDIO_UPLOAD_FAILED";
      report(req, "admin.sound_library.upload_rejected", "warning", "Upload de som rejeitado.", { code }, code);
      return res.status(400).json({ success: false,
        error: code === "AUDIO_SIZE_LIMIT" ? "O áudio deve ter até 8 MB." : "Envie um arquivo MP3 válido de até 30 segundos." });
    });
  }

  function validateMetadata(body = {}, current = {}) {
    const name = String(body.name ?? current.name ?? "").trim();
    const category = String(body.category ?? current.category ?? "").trim();
    const description = String(body.description ?? current.description ?? "").trim();
    const licenseName = String(body.license_name ?? current.license_name ?? "").trim();
    const licenseUrl = String(body.license_url ?? current.license_url ?? "").trim();
    const source = String(body.source ?? current.source ?? "").trim();
    let tags = body.tags === undefined ? current.tags || [] : body.tags;
    if (typeof tags === "string") {
      try { tags = JSON.parse(tags); } catch { tags = tags.split(","); }
    }
    if (!Array.isArray(tags)) return { error: "As etiquetas devem ser uma lista." };
    tags = [...new Set(tags.map((tag) => String(tag).trim().slice(0, 32)).filter(Boolean))].slice(0, 10);
    if (!name || name.length > 100) return { error: "Informe um nome de até 100 caracteres." };
    if (!category || category.length > 60) return { error: "Informe uma categoria de até 60 caracteres." };
    if (description.length > 240 || source.length > 200 || licenseName.length > 160 || licenseUrl.length > 500)
      return { error: "Um dos campos ultrapassa o limite permitido." };
    if (licenseUrl && !/^https?:\/\//i.test(licenseUrl)) return { error: "O link da licença deve começar com http:// ou https://." };
    const commercialUse = body.commercial_use === undefined ? !!current.commercial_use
      : body.commercial_use === true || body.commercial_use === "true" || body.commercial_use === "1";
    return { value: { name, category, tags, description, license_name: licenseName,
      license_url: licenseUrl, source, commercial_use: commercialUse } };
  }

  function inspectUpload(req, res) {
    if (!req.file) {
      report(req, "admin.sound_library.upload_rejected", "warning", "Upload sem arquivo de áudio.", { code: "AUDIO_FILE_REQUIRED" }, "AUDIO_FILE_REQUIRED");
      res.status(400).json({ success: false, error: "Selecione um arquivo MP3." });
      return null;
    }
    try {
      return soundLibrary.validateMp3(req.file.path, { maxBytes: MAX_BYTES, maxDurationSeconds: MAX_DURATION_SECONDS });
    } catch (error) {
      removeFile(req.file.path);
      const code = ["AUDIO_SIZE_INVALID", "AUDIO_DURATION_LIMIT"].includes(error.message) ? error.message : "AUDIO_INVALID";
      report(req, "admin.sound_library.upload_rejected", "warning", "Arquivo de áudio inválido ou fora dos limites.", { code }, code);
      res.status(400).json({ success: false,
        error: code === "AUDIO_DURATION_LIMIT" ? "O áudio deve ter no máximo 30 segundos." : "O MP3 enviado não é válido ou está fora do limite de tamanho." });
      return null;
    }
  }

  app.get("/sound-library/:id/audio", (req, res) => {
    const asset = db.getSoundLibraryAsset(req.params.id);
    if (!asset || !["published", "archived"].includes(asset.status)) return res.sendStatus(404);
    res.set({ "Cache-Control": "public, max-age=300", "X-Content-Type-Options": "nosniff", "Content-Type": "audio/mpeg" });
    if (!asset.storage_key) {
      if (asset.public_url && /^\/corda-audio\/[a-z0-9_-]+\.mp3$/i.test(asset.public_url)) return res.redirect(302, asset.public_url);
      return res.sendStatus(404);
    }
    const audioPath = path.resolve(storageDir, asset.storage_key);
    if (!audioPath.startsWith(path.resolve(storageDir) + path.sep)) return res.sendStatus(404);
    if (!fs.existsSync(audioPath)) return res.sendStatus(404);
    res.sendFile(audioPath, (error) => { if (error && !res.headersSent) res.sendStatus(404); });
  });

  app.get("/api/admin/sound-library", auth.requireAdmin, (req, res) => {
    const status = ["draft", "published", "archived", "all"].includes(req.query.status) ? req.query.status : "all";
    const result = db.listSoundLibraryAssets({ search: req.query.search, category: req.query.category,
      status, page: req.query.page, pageSize: req.query.page_size, includeAllCategories: true });
    res.set("Cache-Control", "no-store").json({ success: true, ...result, items: result.items.map(publicAsset) });
  });

  app.post("/api/admin/sound-library", auth.requireAdmin, uploadFile(), (req, res) => {
    const metadata = validateMetadata(req.body);
    if (metadata.error) { removeFile(req.file?.path); report(req, "admin.sound_library.metadata_rejected", "warning", "Metadados do som rejeitados.", { code: "METADATA_INVALID" }, "METADATA_INVALID"); return res.status(400).json({ success: false, error: metadata.error }); }
    const audio = inspectUpload(req, res);
    if (!audio) return;
    const id = crypto.randomUUID();
    const storageKey = `${crypto.randomUUID()}.mp3`;
    const finalPath = path.join(storageDir, storageKey);
    try {
      fs.renameSync(req.file.path, finalPath);
      const asset = db.createSoundLibraryAsset({ id, ...metadata.value, storage_key: storageKey,
        ...audio, created_by: req.user.id });
      report(req, "admin.sound_library.created", "info", "Rascunho de som criado.", { asset_id: id, file_size_bytes: audio.size_bytes, duration_ms: audio.duration_ms });
      res.status(201).json({ success: true, asset: publicAsset(asset) });
    } catch {
      removeFile(finalPath); removeFile(req.file?.path);
      report(req, "admin.sound_library.create_failed", "error", "Não foi possível criar o som.", { code: "SOUND_CREATE_FAILED" }, "SOUND_CREATE_FAILED");
      res.status(500).json({ success: false, error: "Não foi possível salvar o som." });
    }
  });

  app.put("/api/admin/sound-library/:id", auth.requireAdmin, (req, res) => {
    const current = db.getSoundLibraryAsset(req.params.id);
    if (!current) return res.status(404).json({ success: false, error: "Som não encontrado." });
    const metadata = validateMetadata(req.body, current);
    if (metadata.error) { report(req, "admin.sound_library.metadata_rejected", "warning", "Metadados do som rejeitados.", { asset_id: current.id, code: "METADATA_INVALID" }, "METADATA_INVALID"); return res.status(400).json({ success: false, error: metadata.error }); }
    try {
      const asset = db.updateSoundLibraryAsset(current.id, { ...metadata.value, actor_id: req.user.id });
      report(req, "admin.sound_library.updated", "info", "Metadados do som atualizados.", { asset_id: current.id });
      res.json({ success: true, asset: publicAsset(asset) });
    } catch {
      report(req, "admin.sound_library.update_failed", "error", "Não foi possível atualizar o som.", { asset_id: current.id, code: "SOUND_UPDATE_FAILED" }, "SOUND_UPDATE_FAILED");
      res.status(500).json({ success: false, error: "Não foi possível atualizar o som." });
    }
  });

  app.post("/api/admin/sound-library/:id/audio", auth.requireAdmin, uploadFile(), (req, res) => {
    const current = db.getSoundLibraryAsset(req.params.id);
    if (!current) { removeFile(req.file?.path); return res.status(404).json({ success: false, error: "Som não encontrado." }); }
    const audio = inspectUpload(req, res);
    if (!audio) return;
    const storageKey = `${crypto.randomUUID()}.mp3`;
    const finalPath = path.join(storageDir, storageKey);
    let persisted = false;
    try {
      fs.renameSync(req.file.path, finalPath);
      const oldKey = db.replaceSoundLibraryAudio(current.id, { storage_key: storageKey, ...audio, actor_id: req.user.id });
      persisted = true;
      const asset = db.getSoundLibraryAsset(current.id);
      if (oldKey && oldKey !== storageKey) removeFile(path.join(storageDir, oldKey));
      report(req, "admin.sound_library.audio_replaced", "info", "Arquivo de som substituído.", { asset_id: current.id, file_size_bytes: audio.size_bytes, duration_ms: audio.duration_ms });
      res.json({ success: true, asset: publicAsset(asset) });
    } catch {
      if (!persisted) removeFile(finalPath);
      removeFile(req.file.path);
      report(req, "admin.sound_library.audio_replace_failed", "error", "Não foi possível substituir o áudio.", { asset_id: current.id, code: "AUDIO_REPLACE_FAILED" }, "AUDIO_REPLACE_FAILED");
      res.status(500).json({ success: false, error: "Não foi possível substituir o áudio." });
    }
  });

  app.post("/api/admin/sound-library/:id/publish", auth.requireAdmin, (req, res) => {
    const asset = db.getSoundLibraryAsset(req.params.id);
    if (!asset) return res.status(404).json({ success: false, error: "Som não encontrado." });
    if ((!asset.storage_key && !asset.public_url) || !asset.license_name || !asset.commercial_use) {
      report(req, "admin.sound_library.publish_rejected", "warning", "Som não publicado: licença comercial pendente.", { asset_id: asset.id, code: "SOUND_LICENSE_REQUIRED" }, "SOUND_LICENSE_REQUIRED");
      return res.status(400).json({ success: false, error: "Informe a licença e confirme o uso comercial antes de publicar." });
    }
    const updated = db.setSoundLibraryStatus(asset.id, "published", req.user.id);
    report(req, "admin.sound_library.published", "info", "Som publicado na biblioteca.", { asset_id: asset.id });
    res.json({ success: true, asset: publicAsset(updated) });
  });

  app.post("/api/admin/sound-library/:id/archive", auth.requireAdmin, (req, res) => {
    const updated = db.setSoundLibraryStatus(req.params.id, "archived", req.user.id);
    if (!updated) return res.status(404).json({ success: false, error: "Som não encontrado." });
    report(req, "admin.sound_library.archived", "info", "Som arquivado sem remover vínculos existentes.", { asset_id: updated.id });
    res.json({ success: true, asset: publicAsset(updated) });
  });

  app.get("/api/admin/sound-library/:id/references", auth.requireAdmin, (req, res) => {
    if (!db.getSoundLibraryAsset(req.params.id)) return res.status(404).json({ success: false, error: "Som não encontrado." });
    res.set("Cache-Control", "no-store").json({ success: true, references: db.getSoundLibraryReferences(req.params.id) });
  });
};
