module.exports = function registerSettingsTtsRoutes(app, { db, auth, getTenant, daemonSend, readTenantSettings, logstore }) {
  const DEFAULT_SETTINGS = db.DEFAULT_SETTINGS;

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
};
