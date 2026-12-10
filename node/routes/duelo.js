const registerDueloRoutes = function registerDueloRoutes(app, { db, path, fs, multer, PUBLIC_DIR, GIFT_IMAGE_MAP_PATH, GIFT_TAGS_PATH, auth, requireFeature, getTenant, daemonSend, liveOnline, broadcastToClients, readGiftTags }) {
const dueloUpload = multer({
  storage: multer.diskStorage({
    destination: (req, file, cb) => {
      const dir = path.join(PUBLIC_DIR, "duelo-audio", String(req.user.id));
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

  return { dueloInitialState, dueloGiftsPayload };
};

module.exports = registerDueloRoutes;
