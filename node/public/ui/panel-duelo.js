// ---------------- Duelo 1x1 ----------------
let dueloActive = false;
let dueloSettings = { mode: "hp", hp_start: 100, hp_max: 100, shield_start: 100, shield_max: 200, dmg_punch: 10, dmg_kick: 15, dmg_uppercut: 20, reset_delay_s: 6, vote_target: 0 };
let dueloGifts = [];

async function loadDueloState() {
  if (dueloHydrated) return; // Não reidratar por cima de edições locais pendentes.
  try {
    const data = await apiFetch("/api/duelo/config");
    if (!data.success) throw new Error(data.error || "Falha ao carregar");
    dueloActive = !!data.active;
    if (data.settings && typeof data.settings === "object") {
      dueloSettings = Object.assign({}, dueloSettings, data.settings);
      if (data.settings.layout && typeof data.settings.layout === "object") {
        dueloLayout = Object.assign(JSON.parse(JSON.stringify(DUELO_LAYOUT_DEFAULT)), data.settings.layout);
      }
      dueloScene = ["brasilia", "sao-paulo", "rio-de-janeiro", "salvador", "tribunal", "festa-da-picanha", "pantano", "sala-de-controle-global", "usinas-aeolicas"].includes(data.settings.scene) ? data.settings.scene : "brasilia";
      dueloSfxVol = data.settings.sfx_volume != null ? data.settings.sfx_volume : 92;
      const mu = data.settings.music || {};
      dueloMusicOn = !!mu.enabled;
      dueloMusicVol = mu.volume != null ? mu.volume : 50;
      dueloMusicFiles = Array.isArray(mu.files) ? mu.files.slice() : [];
      const idl = data.settings.idle || {};
      dueloIdleOn = idl.enabled !== false;
      dueloIdleEnter = idl.enter_after != null ? idl.enter_after : 10;
      dueloIdleInterval = idl.interval != null ? idl.interval : 7;
      dueloMatchRestart = data.settings.match_restart_delay_s != null ? data.settings.match_restart_delay_s : 8;
      dueloSupporters = Object.assign(dueloSupportersDefault(), data.settings.supporters || {});
      dueloGameMode = (data.settings.game_mode === "timed" || data.settings.game_mode === "hp_new") ? data.settings.game_mode : "hp";
      dueloRoundTime = data.settings.round_time_s != null ? data.settings.round_time_s : 180;
      dueloResultDelay = data.settings.round_result_delay_s != null ? data.settings.round_result_delay_s : 8;
      dueloHpNew = data.settings.hp_start != null ? data.settings.hp_start : 10000;
      dueloDmgMult = data.settings.damage_multiplier != null ? data.settings.damage_multiplier : 1;
      dueloTapTarget = data.settings.tap_target != null ? data.settings.tap_target : 500;
      dueloTapDamage = data.settings.tap_damage != null ? data.settings.tap_damage : 100;
      dueloHpNewDelay = data.settings.reset_delay_s != null ? data.settings.reset_delay_s : 6;
      const spk = data.settings.special_attacks || {};
      dueloSpecials = {};
      Object.keys(DUELO_SPECIALS_META).forEach((k) => {
        const m = DUELO_SPECIALS_META[k];
        dueloSpecials[k] = Object.assign({}, { gift_name: "", gift_id: "", damage: m.damage || 900, enabled: false, side: m.side, sequence: m.sequence }, spk[k] || {});
      });
      const mg = data.settings.main_gifts || {};
      dueloMainFlavio = { gift_name: String(mg.flavio && mg.flavio.gift_name || "").trim() };
      dueloMainLula = { gift_name: String(mg.lula && mg.lula.gift_name || "").trim() };
      const eg = data.settings.extra_gifts || {};
      dueloExtras = {
        flavio: Array.isArray(eg.flavio) ? eg.flavio.map((x) => ({ gift_name: String(x.gift_name || ""), enabled: x.enabled !== false })) : [],
        lula: Array.isArray(eg.lula) ? eg.lula.map((x) => ({ gift_name: String(x.gift_name || ""), enabled: x.enabled !== false })) : [],
      };
    }
    dueloGifts = Array.isArray(data.gifts) ? data.gifts.map((g) => Object.assign({}, g)) : [];
    renderDueloGifts();
    renderDueloSettings();
    renderLayoutEditor();
    renderSupporters();
    setDueloStatusButtons(dueloActive);
    dueloHydrated = true; preferenceHydration("duelo", true);
  } catch (e) { preferenceHydration("duelo", false, "Não foi possível carregar. Recarregue o painel para tentar novamente."); }
}

function dueloSyncFlat(s) {
  if (!s) return;
  dueloSettings = Object.assign({}, dueloSettings, s);
  if (s.layout && typeof s.layout === "object") dueloLayout = Object.assign(JSON.parse(JSON.stringify(DUELO_LAYOUT_DEFAULT)), s.layout);
  dueloScene = ["brasilia", "sao-paulo", "rio-de-janeiro", "salvador", "tribunal", "festa-da-picanha", "pantano", "sala-de-controle-global", "usinas-aeolicas"].includes(s.scene) ? s.scene : dueloScene;
  dueloSfxVol = s.sfx_volume != null ? s.sfx_volume : dueloSfxVol;
  const mu = s.music || {};
  dueloMusicOn = !!mu.enabled;
  dueloMusicVol = mu.volume != null ? mu.volume : dueloMusicVol;
  dueloMusicFiles = Array.isArray(mu.files) ? mu.files.slice() : dueloMusicFiles;
  const idl = s.idle || {};
  dueloIdleOn = idl.enabled !== false;
  dueloIdleEnter = idl.enter_after != null ? idl.enter_after : dueloIdleEnter;
  dueloIdleInterval = idl.interval != null ? idl.interval : dueloIdleInterval;
  dueloMatchRestart = s.match_restart_delay_s != null ? s.match_restart_delay_s : dueloMatchRestart;
  dueloGameMode = ["hp", "timed", "hp_new"].includes(s.game_mode) ? s.game_mode : dueloGameMode;
  dueloRoundTime = s.round_time_s != null ? s.round_time_s : dueloRoundTime;
  dueloResultDelay = s.round_result_delay_s != null ? s.round_result_delay_s : dueloResultDelay;
  dueloHpNew = s.hp_start != null ? s.hp_start : dueloHpNew;
  dueloDmgMult = s.damage_multiplier != null ? s.damage_multiplier : dueloDmgMult;
  dueloTapTarget = s.tap_target != null ? s.tap_target : dueloTapTarget;
  dueloTapDamage = s.tap_damage != null ? s.tap_damage : dueloTapDamage;
  dueloHpNewDelay = s.reset_delay_s != null ? s.reset_delay_s : dueloHpNewDelay;
  const mg = s.main_gifts || {};
  dueloMainFlavio = { gift_name: String((mg.flavio && mg.flavio.gift_name) || "").trim() };
  dueloMainLula = { gift_name: String((mg.lula && mg.lula.gift_name) || "").trim() };
  const eg = s.extra_gifts || {};
  dueloExtras = {
    flavio: Array.isArray(eg.flavio) ? eg.flavio.map((x) => ({ gift_name: String(x.gift_name || ""), enabled: x.enabled !== false })) : [],
    lula: Array.isArray(eg.lula) ? eg.lula.map((x) => ({ gift_name: String(x.gift_name || ""), enabled: x.enabled !== false })) : [],
  };
  if (s.supporters && typeof s.supporters === "object") dueloSupporters = Object.assign(dueloSupportersDefault(), s.supporters);
  const spks = s.special_attacks || {};
  dueloSpecials = {};
  Object.keys(DUELO_SPECIALS_META).forEach((k) => {
    const m = DUELO_SPECIALS_META[k];
    dueloSpecials[k] = Object.assign({}, { gift_name: "", gift_id: "", damage: m.damage || 900, enabled: false, side: m.side, sequence: m.sequence }, spks[k] || {});
  });
}

function renderDueloSettings() {
  const set = (id, v) => { const el = document.getElementById(id); if (el) el.value = v; };
  set("dueloHpRound", dueloSettings.hp_max || dueloSettings.hp_start || 100);
  set("dueloShieldStart", dueloSettings.shield_start);
  set("dueloShieldMax", dueloSettings.shield_max);
  set("dueloDmgPunch", dueloSettings.dmg_punch);
  set("dueloDmgKick", dueloSettings.dmg_kick);
  set("dueloDmgUppercut", dueloSettings.dmg_uppercut);
  set("dueloResetDelay", dueloSettings.reset_delay_s);
  set("dueloMaxVotes", dueloSettings.vote_target != null ? dueloSettings.vote_target : (dueloSettings.max_votes || 0));
  const sc = document.getElementById("dueloScene");
  if (sc) sc.value = dueloScene;
  const sfx = document.getElementById("dueloSfxVol");
  if (sfx) sfx.value = dueloSfxVol;
  const lblS = document.getElementById("dueloSfxLbl");
  if (lblS) lblS.textContent = dueloSfxVol + "%";
  const on = document.getElementById("dueloMusicOn");
  if (on) on.checked = dueloMusicOn;
  const mvol = document.getElementById("dueloMusicVol");
  if (mvol) mvol.value = dueloMusicVol;
  const lblM = document.getElementById("dueloMusicLbl");
  if (lblM) lblM.textContent = dueloMusicVol + "%";
  const idOn = document.getElementById("dueloIdleOn");
  if (idOn) idOn.checked = dueloIdleOn;
  const idEnt = document.getElementById("dueloIdleEnter");
  if (idEnt) idEnt.value = dueloIdleEnter;
  const idInt = document.getElementById("dueloIdleInterval");
  if (idInt) idInt.value = dueloIdleInterval;
  const mr = document.getElementById("dueloMatchRestart");
  if (mr) mr.value = dueloMatchRestart;
  const mg = document.getElementById("dueloModeGame");
  if (mg) mg.value = dueloGameMode;
  set("dueloRoundTime", dueloRoundTime);
  set("dueloResultDelay", dueloResultDelay);
  set("dueloHpNew", dueloHpNew);
  set("dueloDmgMult", dueloDmgMult);
  set("dueloTapTarget", dueloTapTarget);
  set("dueloTapDamage", dueloTapDamage);
  set("dueloHpNewDelay", dueloHpNewDelay);
  renderDueloSpecials();
  const mfn = document.getElementById("dueloMainFName");
  if (mfn) mfn.value = dueloMainFlavio.gift_name;
  const mln = document.getElementById("dueloMainLName");
  if (mln) mln.value = dueloMainLula.gift_name;
  applyDueloModeUI();
  renderDueloExtras();
  bindMainAutocompletes();
  renderMusicList();
}

function renderMusicList() {
  const box = document.getElementById("dueloMusicList");
  if (!box) return;
  if (!dueloMusicFiles.length) { box.innerHTML = '<div class="text-secondary" style="font-size:0.75rem">Nenhuma música — adicione acima.</div>'; return; }
  box.innerHTML = dueloMusicFiles.map((f, i) => `
    <div class="d-flex justify-content-between align-items-center bg-white border border-dark rounded p-1 mb-1" style="font-size:0.78rem">
      <span class="text-truncate" style="max-width:60%">${esc(f)}</span>
      <span>
        <button class="btn btn-nb btn-dark btn-tiny me-1" onclick="musicMove(${i}, -1)" ${i === 0 ? 'disabled' : ''}>↑</button>
        <button class="btn btn-nb btn-dark btn-tiny me-1" onclick="musicMove(${i}, 1)" ${i === dueloMusicFiles.length - 1 ? 'disabled' : ''}>↓</button>
        <button class="btn btn-nb btn-danger btn-tiny" onclick="musicRemove(${i})">×</button>
      </span>
    </div>`).join("");
}

function musicMove(i, dir) {
  const j = i + dir;
  if (j < 0 || j >= dueloMusicFiles.length) return;
  const t = dueloMusicFiles[i]; dueloMusicFiles[i] = dueloMusicFiles[j]; dueloMusicFiles[j] = t;
  renderMusicList();
}

function musicRemove(i) {
  dueloMusicFiles.splice(i, 1);
  renderMusicList();
}

async function uploadDueloMusic(input) {
  if (!input.files || !input.files[0]) return;
  const fd = new FormData();
  fd.append("file", input.files[0]);
  fd.append("gift_id", "musica");
  try {
    const res = await fetch("/api/duelo/audio", { method: "POST", headers: { Authorization: "Bearer " + token }, body: fd });
    const data = await res.json();
    if (data.success) { dueloMusicFiles.push(data.filename); renderMusicList(); dueloMsg("Música adicionada: " + data.filename); }
    else dueloMsg(data.error || "Erro no upload da música");
  } catch (e) { dueloMsg("Erro de rede: " + e.message); }
  input.value = "";
}

// ---- Apoios Especiais ----
const DUELO_SUPPORTERS_META = {
  nikolas: { side: "flavio", label: "NIKOLAS FERREIRA" },
  "lucas-pavanato": { side: "flavio", label: "LUCAS PAVANATO" },
  "ana-elisa": { side: "lula", label: "ANA ELISA" },
  "erika-hilton": { side: "lula", label: "ERIKA HILTON" },
};
let dueloSupporters = {};

function dueloSupportersDefault() {
  const d = {};
  for (const k of Object.keys(DUELO_SUPPORTERS_META)) d[k] = { enabled: true, side: DUELO_SUPPORTERS_META[k].side, gift_name: "", damage: 30, audio: "" };
  return d;
}

function renderSupporters() {
  const groups = { flavio: "dueloSupportersList-flavio", lula: "dueloSupportersList-lula" };
  for (const side of Object.keys(groups)) {
    const box = document.getElementById(groups[side]);
    if (!box) continue;
    const html = Object.keys(DUELO_SUPPORTERS_META).filter((k) => DUELO_SUPPORTERS_META[k].side === side).map(supBlock).join("");
    box.innerHTML = html;
  }
  Object.keys(DUELO_SUPPORTERS_META).forEach(bindSup);
}

function supBlock(k) {
  const m = DUELO_SUPPORTERS_META[k];
  const s = dueloSupporters[k] || {};
  return `<div class="sup-line">
      <label class="sup-lbl">${m.label}</label>
      <div class="position-relative">
        <input type="text" class="form-control sup-name" data-sup="${k}" value="${esc(s.gift_name || '')}" placeholder="Buscar gift..." autocomplete="off">
        <div class="duelo-ac gift-ac" data-supac="${k}" style="display:none;position:absolute;top:100%;left:0;right:0;background:#fff;border:2px solid #000;border-radius:0 0 8px 8px;max-height:160px;overflow-y:auto;z-index:130;box-shadow:3px 3px 0 #000"></div>
      </div>
      <div class="mode-dano"><input type="number" class="form-control" data-supf="damage" data-sup="${k}" value="${s.damage || 30}" min="1" title="Dano (HP)"></div>
      <div class="sup-audio"><input type="file" class="form-control" accept="audio/*,.mp3,.wav,.ogg" data-supaudio="${k}" title="Áudio"><span class="duelo-help" style="display:block">${s.audio ? esc(s.audio) : ''}</span></div>
      <label class="duelo-check mb-0"><input type="checkbox" class="form-check-input" data-supf="enabled" data-sup="${k}" ${s.enabled !== false ? 'checked' : ''}> Ativo</label>
    </div>`;
}

function bindSup(k) {
  const doc = document;
  const inputs = doc.querySelectorAll('[data-sup="' + k + '"]');
  inputs.forEach((el) => {
    const f = el.getAttribute("data-supf");
    if (!f) return;
    el.addEventListener("change", () => {
      dueloSupporters[k] = dueloSupporters[k] || {};
      dueloSupporters[k][f] = f === "enabled" ? el.checked : el.value;
      dueloQuickSave();
    });
  });
  const au = doc.querySelector('[data-supaudio="' + k + '"]');
  if (au) {
    au.addEventListener("change", () => uploadDueloSupportAudio(k, au));
  }
  const name = doc.querySelector('.sup-name[data-sup="' + k + '"]');
  const ac = doc.querySelector('[data-supac="' + k + '"]');
  if (name && ac) {
    name.addEventListener("focus", () => openSupAc(k));
    name.addEventListener("input", () => openSupAc(k));
    name.addEventListener("blur", () => { setTimeout(() => { ac.style.display = "none"; ac.innerHTML = ""; }, 200); });
    name.addEventListener("keydown", (e) => {
      if (e.key === "Escape") { ac.style.display = "none"; ac.innerHTML = ""; }
      else if (e.key === "Enter") {
        e.preventDefault();
        const first = ac.querySelector(".ac-item");
        if (first) selectSupName(k, first.getAttribute("data-val"));
      }
    });
  }
}

function openSupAc(k) {
  const name = document.querySelector('.sup-name[data-sup="' + k + '"]');
  const ac = document.querySelector('[data-supac="' + k + '"]');
  if (!name || !ac || !giftTagList.length) return;
  const q = name.value.trim().toLowerCase();
  const list = giftTagList.filter((g) => !q || g.name.toLowerCase().includes(q) || getGiftPtName(g.name).toLowerCase().includes(q)).slice(0, 20);
  if (!list.length) { ac.style.display = "none"; ac.innerHTML = ""; return; }
  ac.innerHTML = list.map((g) => {
    const imageUrl = giftImageUrl(g);
    return `<div class="ac-item" data-val="${esc(g.name)}">${imageUrl ? `<img src="${esc(imageUrl)}" alt="" onerror="this.remove()">` : ""}<span class="ac-name">${esc(getGiftLabel(g.name))}</span><span class="ac-diam">${g.diamond_count} 💎</span></div>`;
  }).join("");
  bindGiftImageFallbacks(ac);
  ac.style.display = "block";
  ac.querySelectorAll(".ac-item").forEach((el) => {
    el.addEventListener("mousedown", (e) => {
      e.preventDefault();
      selectSupName(k, el.getAttribute("data-val"));
    });
  });
}

function selectSupName(k, name) {
  const input = document.querySelector('.sup-name[data-sup="' + k + '"]');
  if (input) input.value = name;
  dueloSupporters[k] = dueloSupporters[k] || {};
  dueloSupporters[k].gift_name = name;
  const ac = document.querySelector('[data-supac="' + k + '"]');
  if (ac) { ac.style.display = "none"; ac.innerHTML = ""; }
  dueloQuickSave();
}

async function uploadDueloSupportAudio(k, input) {
  if (!input.files || !input.files[0]) return;
  const fd = new FormData();
  fd.append("file", input.files[0]);
  fd.append("gift_id", "support-" + k);
  try {
    const res = await fetch("/api/duelo/audio", { method: "POST", headers: { Authorization: "Bearer " + token }, body: fd });
    const data = await res.json();
    if (data.success) { dueloSupporters[k] = dueloSupporters[k] || {}; dueloSupporters[k].audio = data.filename; dueloQuickSave(); dueloMsg("Áudio do apoio definido: " + data.filename); }
    else dueloMsg(data.error || "Erro no upload");
  } catch (e) { dueloMsg("Erro de rede: " + e.message); }
}

function dueloModeChanged() {
  const v = (document.getElementById("dueloModeGame") || {}).value;
  dueloGameMode = (v === "timed" || v === "hp_new") ? v : "hp";
  updateModeVisibility();
  renderSupporterFields();
  renderLayoutEditor();
  dueloQuickSave();
}

function updateModeVisibility() {
  const root = document.getElementById("tab-duelo");
  if (root) root.setAttribute("data-game-mode", dueloGameMode);
  const help = document.getElementById("dueloSupportersHelp");
  if (help) {
    help.textContent = dueloGameMode === "timed"
      ? "Presente que invoca um apoio, executa uma ação visual e soma votos. Não há dano neste modo. Lado definido por apoio: Nikolas e Lucas = Flávio; Ana Elisa e Erika = Lula."
      : "Presente que invoca um apoio, aplica o dano configurado e soma votos. Lado definido por apoio: Nikolas e Lucas = Flávio; Ana Elisa e Erika = Lula.";
  }
  const ml = document.getElementById("dueloModeLbl");
  if (ml) ml.textContent = { hp: "Debate por HP", timed: "Debate por Tempo", hp_new: "Batalha (HP Novo)" }[dueloGameMode] || "Debate por HP";
  const sl = document.getElementById("dueloSceneLbl");
  if (sl) {
    const scLbls = { brasilia: "Brasília", "sao-paulo": "São Paulo", "rio-de-janeiro": "Rio de Janeiro", salvador: "Salvador", tribunal: "STF", "festa-da-picanha": "Festa da Picanha", pantano: "Pântano", "sala-de-controle-global": "Sala de Controle Global", "usinas-aeolicas": "Usinas Eólicas" };
    const sc = (document.getElementById("dueloScene") || {}).value || dueloScene;
    sl.textContent = scLbls[sc] || sc || "Brasília";
  }
}

function renderSupporterFields() {
  renderSupporters();
}

function applyDueloModeUI() {
  updateModeVisibility();
}

function dueloExtrasClean() {
  const out = { flavio: [], lula: [] };
  for (const side of ["flavio", "lula"]) {
    (dueloExtras[side] || []).forEach((g) => {
      if (g && String(g.gift_name || "").trim()) {
        out[side].push({ gift_name: String(g.gift_name || "").trim(), enabled: g.enabled !== false, action: "vote_only" });
      }
    });
  }
  return out;
}

function dueloAddExtra(side) {
  dueloExtras[side] = dueloExtras[side] || [];
  dueloExtras[side].push({ gift_name: "", enabled: true });
  renderDueloExtras();
}

function dueloRemoveExtra(side, i) {
  if (Array.isArray(dueloExtras[side])) dueloExtras[side].splice(i, 1);
  renderDueloExtras();
  dueloQuickSave();
}

function renderDueloExtras() {
  const map = { flavio: "dueloExtraFlavio", lula: "dueloExtraLula" };
  for (const side of Object.keys(map)) {
    const box = document.getElementById(map[side]);
    if (!box) continue;
    const items = dueloExtras[side] || [];
    if (!items.length) { box.innerHTML = '<div class="text-secondary" style="font-size:0.75rem">Nenhum presente extra.</div>'; continue; }
    box.innerHTML = items.map((e, i) => `
      <div class="d-flex gap-1 align-items-center mb-1" style="font-size:0.78rem">
        <div style="flex:1;position:relative">
          <input type="text" class="form-control form-control-sm duelo-extra-gift" placeholder="Buscar gift..." value="${esc(e.gift_name || '')}" autocomplete="off" data-extra="${side}" data-idx="${i}" data-field="gift_name">
          <div class="duelo-ac gift-ac" data-acfor="dueloac-${side}-${i}" style="display:none;position:absolute;background:#fff;border:2px solid #000;border-radius:0 0 8px 8px;max-height:170px;overflow-y:auto;z-index:132;box-shadow:3px 3px 0 #000"></div>
        </div>
        <input type="checkbox" class="form-check-input" title="Ativo" data-extra="${side}" data-idx="${i}" data-field="enabled" ${e.enabled !== false ? 'checked' : ''}>
        <button class="btn btn-nb btn-danger btn-tiny" onclick="dueloRemoveExtra('${side}',${i})">×</button>
      </div>`).join("");
    box.querySelectorAll("[data-extra][data-field='gift_name']").forEach((el) => {
      const ac = el.parentElement ? el.parentElement.querySelector(".duelo-ac[data-acfor]") : null;
      bindGiftAutocomplete(el, ac);
    });
    box.querySelectorAll("[data-extra]").forEach((el) => {
      el.addEventListener("change", () => {
        const s = el.getAttribute("data-extra");
        const idx = Number(el.getAttribute("data-idx"));
        const f = el.getAttribute("data-field");
        if (dueloExtras[s] && dueloExtras[s][idx]) dueloExtras[s][idx][f] = f === "enabled" ? el.checked : el.value;
        dueloQuickSave();
      });
    });
  }
}

function bindGiftAutocomplete(input, ac) {
  if (!input || input._mainBound) return;
  input._mainBound = true;
  const stop = () => { if (ac) { ac.style.display = "none"; ac.innerHTML = ""; } };
  const setValue = (v) => {
    input.value = v;
    const s = input.getAttribute("data-extra");
    const idx = input.getAttribute("data-idx");
    if (s && idx != null && dueloExtras[s] && dueloExtras[s][idx]) dueloExtras[s][idx].gift_name = v;
    if (input.id === "dueloMainFName") dueloMainFlavio.gift_name = v;
    if (input.id === "dueloMainLName") dueloMainLula.gift_name = v;
    stop();
    dueloQuickSave();
  };
  const open = () => {
    if (!ac || !giftTagList.length) return;
    const q = input.value.trim().toLowerCase();
    const list = giftTagList.filter((g) => !q || g.name.toLowerCase().includes(q) || getGiftPtName(g.name).toLowerCase().includes(q)).slice(0, 20);
    if (!list.length) { ac.style.display = "none"; ac.innerHTML = ""; return; }
    ac.innerHTML = list.map((g) => {
      const imageUrl = giftImageUrl(g);
      return `<div class="ac-item" data-val="${esc(g.name)}">${imageUrl ? `<img src="${esc(imageUrl)}" alt="" onerror="this.remove()">` : ""}<span class="ac-name">${esc(getGiftLabel(g.name))}</span><span class="ac-diam">${g.diamond_count} 💎</span></div>`;
    }).join("");
    bindGiftImageFallbacks(ac);
    ac.style.display = "block";
    ac.querySelectorAll(".ac-item").forEach((it) => {
      it.addEventListener("mousedown", (e) => { e.preventDefault(); setValue(it.getAttribute("data-val")); });
    });
  };
  input.addEventListener("focus", open);
  input.addEventListener("input", open);
  input.addEventListener("blur", () => setTimeout(stop, 200));
  input.addEventListener("keydown", (e) => {
    if (e.key === "Escape") stop();
    else if (e.key === "Enter") { e.preventDefault(); const first = ac && ac.querySelector(".ac-item"); if (first) setValue(first.getAttribute("data-val")); else stop(); }
  });
}

function bindMainAutocompletes() {
  document.querySelectorAll("input.duelo-main").forEach((input) => {
    const ac = document.querySelector('[data-mainac="' + input.getAttribute("data-main") + '"]');
    bindGiftAutocomplete(input, ac);
  });
}

function renderDueloSpecials() {
  const box = document.getElementById("dueloSpecialsBox");
  if (!box) return;
  const KEY = DUELO_SPECIALS_META;
  box.innerHTML = Object.keys(KEY).map((k) => {
    const s = dueloSpecials[k] || {};
    return `<div class="sup-line">
      <label class="sup-lbl">${KEY[k].label}</label>
      <div class="position-relative">
        <input type="text" class="form-control duelo-spec-gift" data-spec="${k}" value="${esc(s.gift_name || '')}" placeholder="Buscar gift..." autocomplete="off">
        <div class="duelo-ac gift-ac" data-specac="${k}" style="display:none;position:absolute;top:100%;left:0;right:0;background:#fff;border:2px solid #000;border-radius:0 0 8px 8px;max-height:160px;overflow-y:auto;z-index:130;box-shadow:3px 3px 0 #000"></div>
      </div>
      <div class="mode-dano"><input type="number" class="form-control" data-specf="damage" data-spec="${k}" value="${s.damage != null ? s.damage : 900}" min="1" title="Dano (HP)"></div>
      <div class="sup-audio"><input type="file" class="form-control" accept="audio/*,.mp3,.wav,.ogg" data-specaudio="${k}" title="Áudio"><span class="duelo-help" style="display:block">${s.audio ? esc(s.audio) : ''}</span></div>
      <label class="duelo-check mb-0"><input type="checkbox" class="form-check-input" data-specf="enabled" data-spec="${k}" ${s.enabled !== false ? 'checked' : ''}> Ativo</label>
    </div>`;
  }).join("");
  box.querySelectorAll(".duelo-spec-gift").forEach((inp) => {
    const k = inp.getAttribute("data-spec");
    const ac = document.querySelector('[data-specac="' + k + '"]');
    bindGiftAutocomplete(inp, ac);
  });
  box.querySelectorAll("[data-specf]").forEach((el) => {
    el.addEventListener("change", () => {
      const k = el.getAttribute("data-spec");
      const f = el.getAttribute("data-specf");
      dueloSpecials[k] = dueloSpecials[k] || {};
      dueloSpecials[k][f] = f === "enabled" ? el.checked : el.value;
      dueloQuickSave();
    });
  });
  box.querySelectorAll("[data-specaudio]").forEach((el) => {
    el.addEventListener("change", () => uploadDueloSpecialAudio(el.getAttribute("data-specaudio"), el));
  });
}

async function uploadDueloSpecialAudio(k, input) {
  if (!input.files || !input.files[0]) return;
  const fd = new FormData();
  fd.append("file", input.files[0]);
  fd.append("gift_id", "special-" + k);
  try {
    const res = await fetch("/api/duelo/audio", { method: "POST", headers: { Authorization: "Bearer " + token }, body: fd });
    const data = await res.json();
    if (data.success) {
      dueloSpecials[k] = dueloSpecials[k] || {};
      dueloSpecials[k].audio = data.filename;
      dueloQuickSave();
      renderDueloSpecials();
      dueloMsg("Áudio do especial enviado: " + data.filename);
    } else {
      dueloMsg(data.error || "Erro no upload do áudio");
    }
  } catch (e) {
    dueloMsg("Erro de rede no upload: " + e.message);
  }
}

function hexInt(id, fb) { const el = document.getElementById(id); const x = el ? parseInt(el.value, 10) : NaN; return Number.isFinite(x) ? x : fb; }

function dueloSupportersClean() {
  const out = {};
  for (const k of Object.keys(DUELO_SUPPORTERS_META)) {
    const s = dueloSupporters[k] || {};
    out[k] = {
      enabled: s.enabled !== false,
      side: DUELO_SUPPORTERS_META[k].side,
      gift_name: String(s.gift_name || "").trim(),
      damage: Math.max(1, parseInt(s.damage, 10) || 30),
      audio: typeof s.audio === "string" ? s.audio : "",
    };
  }
  return out;
}

function readDueloSettings() {
  const n = (id) => parseInt(document.getElementById(id) ? document.getElementById(id).value : "0", 10);
  const num = (id, fb) => { const x = n(id); return Number.isFinite(x) ? x : fb; };
  const vida = dueloGameMode === "hp_new" ? Math.max(1, num("dueloHpNew", 10000)) : Math.max(1, num("dueloHpRound", 100));
  const shMax = Math.max(0, num("dueloShieldMax", 200));
  const shStart = Math.min(Math.max(0, num("dueloShieldStart", 100)), shMax);
  return {
    mode: "hp",
    hp_start: vida,
    hp_max: vida,
    shield_start: shStart,
    shield_max: shMax,
    dmg_punch: num("dueloDmgPunch", 10),
    dmg_kick: num("dueloDmgKick", 15),
    dmg_uppercut: num("dueloDmgUppercut", 20),
    reset_delay_s: dueloGameMode === "hp_new" ? num("dueloHpNewDelay", 6) : num("dueloResetDelay", 6),
    vote_target: num("dueloMaxVotes", 0),
    layout: cleanLayout(),
    scene: document.getElementById("dueloScene") ? document.getElementById("dueloScene").value : dueloScene,
    sfx_volume: num("dueloSfxVol", 92),
    music: {
      files: dueloMusicFiles.slice(0, 20),
      volume: num("dueloMusicVol", 50),
      enabled: document.getElementById("dueloMusicOn") ? document.getElementById("dueloMusicOn").checked : false,
    },
    idle: {
      enabled: document.getElementById("dueloIdleOn") ? document.getElementById("dueloIdleOn").checked : true,
      enter_after: num("dueloIdleEnter", 10),
      interval: num("dueloIdleInterval", 7),
    },
    match_restart_delay_s: num("dueloMatchRestart", 8),
    supporters: dueloSupportersClean(),
    game_mode: document.getElementById("dueloModeGame") ? document.getElementById("dueloModeGame").value : dueloGameMode,
    round_time_s: num("dueloRoundTime", 180),
    round_result_delay_s: num("dueloResultDelay", 8),
    damage_multiplier: Math.max(0.1, Math.min(100, parseFloat((document.getElementById("dueloDmgMult") || {}).value || "1") || 1)),
    tap_target: num("dueloTapTarget", 500),
    tap_damage: num("dueloTapDamage", 100),
    main_gifts: {
      flavio: { gift_name: (document.getElementById("dueloMainFName") || {}).value || "" },
      lula: { gift_name: (document.getElementById("dueloMainLName") || {}).value || "" },
    },
    extra_gifts: dueloExtrasClean(),
    special_attacks: (function () {
      const o = {};
      Object.keys(DUELO_SPECIALS_META).forEach((k) => {
        const m = DUELO_SPECIALS_META[k];
        o[k] = {
          side: m.side,
          sequence: m.sequence,
          gift_name: (document.querySelector('.duelo-spec-gift[data-spec="' + k + '"]') || {}).value || "",
          gift_id: "",
          damage: Math.max(0, parseInt((document.querySelector('[data-specf="damage"][data-spec="' + k + '"]') || {}).value || String(m.damage || 900), 10) || 0),
          enabled: !!(document.querySelector('[data-specf="enabled"][data-spec="' + k + '"]') || {}).checked,
          audio: dueloSpecials[k] && typeof dueloSpecials[k] === "object" ? String((dueloSpecials[k].audio) || "") : "",
        };
      });
      return o;
    })(),
  };
}

function setDueloStatusButtons(active) {
  dueloActive = !!active;
  const st = document.getElementById("dueloStatus");
  if (st) st.textContent = active ? "Ativo" : "Parado";
  const start = document.getElementById("btnDueloStart");
  const stop = document.getElementById("btnDueloStop");
  if (start) start.disabled = !!active || window.lastStateStr !== "connected";
  if (stop) stop.disabled = !active;
}

function dueloMsg(text) {
  document.querySelectorAll(".duelo-msg").forEach((el) => { el.textContent = text; });
}

function selectDueloGiftName(i, name) {
  const input = document.querySelector('.duelo-name[data-name="' + i + '"]');
  if (input) input.value = name;
  dueloGifts[i] = dueloGifts[i] || {};
  dueloGifts[i].name = name;
  closeDueloAc(i);
  dueloQuickSave();
}

function closeDueloAc(i) {
  const ac = document.querySelector('.duelo-ac[data-ac="' + i + '"]');
  if (ac) { ac.style.display = "none"; ac.innerHTML = ""; }
}

function openDueloAc(i) {
  const input = document.querySelector('.duelo-name[data-name="' + i + '"]');
  const ac = document.querySelector('.duelo-ac[data-ac="' + i + '"]');
  if (!input || !ac || !giftTagList.length) return;
  const q = input.value.trim().toLowerCase();
  const current = (dueloGifts[i] && dueloGifts[i].name) ? String(dueloGifts[i].name).toLowerCase() : "";
  const list = giftTagList.filter((g) => {
    if (current && g.name.toLowerCase() === current) return false;
    if (!q) return true;
    return g.name.toLowerCase().includes(q) || getGiftPtName(g.name).toLowerCase().includes(q);
  }).slice(0, 20);
  if (!list.length) { ac.style.display = "none"; ac.innerHTML = ""; return; }
  ac.innerHTML = list.map((g) => {
    const imageUrl = giftImageUrl(g);
    return `<div class="ac-item" data-val="${esc(g.name)}">${imageUrl ? `<img src="${esc(imageUrl)}" alt="" onerror="this.remove()">` : ""}<span class="ac-name">${esc(getGiftLabel(g.name))}</span><span class="ac-diam">${g.diamond_count} 💎</span></div>`;
  }).join("");
  bindGiftImageFallbacks(ac);
  ac.style.display = "block";
  ac.querySelectorAll(".ac-item").forEach((el) => {
    el.addEventListener("mousedown", (e) => {
      e.preventDefault();
      selectDueloGiftName(i, el.getAttribute("data-val"));
    });
  });
}

function addDueloGiftRow(character) {
  dueloGifts.push({ name: "", character: (character === "lula" ? "lula" : "flavio"), type: "golpe", action: "punch", damage: 0, audio: "", active: true });
  renderDueloGifts();
  dueloQuickSave();
}

function removeDueloGift(i) {
  dueloGifts.splice(i, 1);
  renderDueloGifts();
  dueloQuickSave();
}

async function uploadDueloAudio(i, file) {
  const fd = new FormData();
  fd.append("file", file);
  try {
    const res = await fetch("/api/duelo/audio", { method: "POST", headers: { Authorization: "Bearer " + token }, body: fd });
    const data = await res.json();
    if (data.success) {
      dueloGifts[i] = dueloGifts[i] || {};
      dueloGifts[i].audio = data.filename;
      dueloQuickSave();
      dueloMsg("Áudio enviado: " + data.filename);
      renderDueloGifts();
    } else dueloMsg(data.error || "Erro no upload");
  } catch (e) { dueloMsg("Erro de rede: " + e.message); }
}

function renderDueloGifts() {
  const count = document.getElementById("dueloCount");
  const n = dueloGifts.filter((g) => g && g.name).length;
  if (count) count.textContent = n;
  for (const char of ["flavio", "lula"]) renderGiftSection(char);
}

function renderGiftSection(char) {
  const box = document.getElementById("dueloGiftsList-" + char);
  if (!box) return;
  box.innerHTML = "";
  const items = dueloGifts.map((g, i) => ({ g: (g || {}), i })).filter(({ g }) => (g.character || "flavio") === char);
  if (!items.length) {
    const none = document.createElement("div");
    none.className = "text-secondary";
    none.style.fontSize = "0.8rem";
    none.textContent = "Nenhum presente cadastrado.";
    box.appendChild(none);
    return;
  }
const head = document.createElement("div");
    head.className = "duelo-gift-head";
    head.innerHTML = "<span>PRESENTE</span><span>TIPO</span><span>AÇÃO / VALOR</span><span>ÁUDIO</span><span>ATIVO</span><span></span>";
    box.appendChild(head);
    items.forEach(({ g, i }) => box.appendChild(buildDueloRow(g, i)));
  }

function buildDueloRow(g_, i) {
  const type = ["escudo", "apoio"].includes(String(g_.type || "").toLowerCase()) ? String(g_.type).toLowerCase() : "golpe";
  const row = document.createElement("div");
  row.className = "duelo-gift-line";
  row.innerHTML = `
      <div class="position-relative">
        <input type="text" class="form-control duelo-name" data-name="${i}" value="${esc(g_.name || '')}" placeholder="Buscar gift..." autocomplete="off">
        <div class="duelo-ac gift-ac" data-ac="${i}" style="display:none;position:absolute;top:100%;left:0;right:0;background:#fff;border:2px solid #000;border-radius:0 0 8px 8px;max-height:160px;overflow-y:auto;z-index:130;box-shadow:3px 3px 0 #000"></div>
      </div>
      <select class="form-select" data-f="type" data-i="${i}">
        <option value="golpe" ${type === 'golpe' ? 'selected' : ''}>Golpe</option>
        <option value="escudo" ${type === 'escudo' ? 'selected' : ''}>Escudo</option>
        <option value="apoio" ${type === 'apoio' ? 'selected' : ''}>Apoio</option>
      </select>
      <div class="duelo-act-cell">
        <select class="form-select duelo-golpe-fields" data-f="action" data-i="${i}" ${type === 'golpe' ? '' : 'style="display:none"'}>
          <option value="punch" ${g_.action === 'kick' || g_.action === 'uppercut' ? '' : 'selected'}>Soco</option>
          <option value="kick" ${g_.action === 'kick' ? 'selected' : ''}>Chute</option>
          <option value="uppercut" ${g_.action === 'uppercut' ? 'selected' : ''}>Levantada</option>
        </select>
        <span class="duelo-act-empty" style="display:${type === 'golpe' ? 'none' : ''}">—</span>
      </div>
      <div class="duelo-val-cell">
        <input type="number" class="form-control duelo-golpe-dano" value="${esc(g_.damage || '')}" placeholder="dano" data-f="damage" data-i="${i}" ${type === 'golpe' ? '' : 'style="display:none"'}>
        <input type="number" class="form-control duelo-escudo-field" value="${esc(g_.shield || '')}" placeholder="+15" data-f="shield" data-i="${i}" ${type === 'escudo' ? '' : 'style="display:none"'}>
        <div class="duelo-apoio-field" style="display:${type === 'apoio' ? '' : 'none'}">Apoio</div>
      </div>
      <div class="duelo-audio-box">
        <input type="file" class="form-control" accept="audio/*,.mp3,.wav,.ogg" data-upload="${i}" title="Áudio">
        <span class="duelo-help" style="display:block">${g_.audio ? esc(g_.audio) : ''}</span>
      </div>
      <label class="duelo-gift-check duelo-check mb-0"><input type="checkbox" class="form-check-input" data-f="active" data-i="${i}" ${g_.active !== false ? 'checked' : ''}></label>
      <button class="duelo-btn duelo-btn--danger duelo-btn--small duelo-gift-x" onclick="removeDueloGift(${i})" title="Remover">×</button>`;

  row.querySelector('[data-f="type"]').addEventListener("change", (e) => {
    const t = e.target.value;
    row.querySelector(".duelo-golpe-fields").style.display = t === "golpe" ? "" : "none";
    row.querySelector(".duelo-golpe-dano").style.display = t === "golpe" ? "" : "none";
    row.querySelector(".duelo-escudo-field").style.display = t === "escudo" ? "" : "none";
    const ap = row.querySelector(".duelo-apoio-field");
    if (ap) ap.style.display = t === "apoio" ? "" : "none";
    const ae = row.querySelector(".duelo-act-empty");
    if (ae) ae.style.display = t === "golpe" ? "none" : "";
  });
  const nameInput = row.querySelector('.duelo-name[data-name="' + i + '"]');
  const acEl = row.querySelector('.duelo-ac[data-ac="' + i + '"]');
  if (nameInput && acEl) {
    nameInput.addEventListener("focus", () => openDueloAc(i));
    nameInput.addEventListener("input", () => openDueloAc(i));
    nameInput.addEventListener("keydown", (e) => {
      if (e.key === "Escape") closeDueloAc(i);
      else if (e.key === "Enter") {
        e.preventDefault();
        const first = acEl.querySelector(".ac-item");
        if (first) selectDueloGiftName(i, first.getAttribute("data-val"));
      }
    });
    nameInput.addEventListener("blur", () => { setTimeout(() => closeDueloAc(i), 200); });
  }
  row.querySelectorAll("[data-f]").forEach((el) => {
    el.addEventListener("change", () => {
      const f = el.getAttribute("data-f");
      const idx = Number(el.getAttribute("data-i"));
      dueloGifts[idx] = dueloGifts[idx] || {};
      dueloGifts[idx][f] = f === "active" ? el.checked : el.value;
    });
  });
  const upEl = row.querySelector("[data-upload]");
  if (upEl) {
    upEl.addEventListener("change", () => {
      if (upEl.files && upEl.files[0]) uploadDueloAudio(i, upEl.files[0]);
    });
  }
  return row;
}

function dueloConfiguredGifts() {
  return dueloGifts.filter((g) => g && g.name && g.active !== false).map((g) => ({
    name: g.name,
    character: g.character,
    type: ["escudo", "apoio"].includes(String(g.type || "").toLowerCase()) ? String(g.type).toLowerCase() : "golpe",
    action: String(g.type || "").toLowerCase() === "golpe" ? (g.action || "punch") : "",
    damage: Math.max(0, parseInt(g.damage, 10) || 0),
    shield: Math.max(0, parseInt(g.shield, 10) || 0),
    audio: typeof g.audio === "string" ? g.audio : "",
    active: true,
  }));
}

// ---- Layout da Arena ----
const DUELO_LAYOUT_DEFAULT = {
  score: { x: 50, y: 5, scale: 1 },
  flavioHud: { x: 2, y: 14, scale: 1 },
  lulaHud: { x: 98, y: 14, scale: 1 },
  flavioGifts: { x: 2, y: 32, scale: 1 },
  lulaGifts: { x: 98, y: 32, scale: 1 },
  fighters: { y: 20, scale: 0.9, gap: 9 },
};
const DUELO_LAYOUT_ITEMS = [
  { key: "score", label: "PLACAR" },
  { key: "flavioHud", label: "HUD FLÁVIO" },
  { key: "lulaHud", label: "HUD LULA" },
  { key: "flavioGifts", label: "PRESENTES FLÁVIO" },
  { key: "lulaGifts", label: "PRESENTES LULA" },
];
let dueloLayout = JSON.parse(JSON.stringify(DUELO_LAYOUT_DEFAULT));
let dueloScene = "brasilia";
let dueloSfxVol = 92;
let dueloMusicOn = false;
let dueloMusicVol = 50;
let dueloMusicFiles = [];
let dueloIdleOn = true;
let dueloIdleEnter = 10;
let dueloIdleInterval = 7;
let dueloMatchRestart = 8;
let dueloGameMode = "hp";
let dueloRoundTime = 180;
let dueloResultDelay = 8;
let dueloHpNew = 10000;
let dueloDmgMult = 1;
let dueloTapTarget = 500;
let dueloTapDamage = 100;
let dueloHpNewDelay = 6;
const DUELO_SPECIALS_META = {
  virou_jacare: { label: "VIROU JACARÉ", side: "flavio", sequence: "bolsonaro_jacare", damage: 900 },
  chuva_picanha: { label: "CHUVA DE PICANHA", side: "lula", sequence: "chuva_picanha", damage: 900 },
};
let dueloSpecials = {};
Object.keys(DUELO_SPECIALS_META).forEach((k) => {
  const m = DUELO_SPECIALS_META[k];
  dueloSpecials[k] = { gift_name: "", gift_id: "", damage: m.damage || 900, enabled: false, side: m.side, sequence: m.sequence };
});
let dueloMainFlavio = { gift_name: "" };
let dueloMainLula = { gift_name: "" };
let dueloExtras = { flavio: [], lula: [] };

function layoutNum(v, lo, hi, fb) { const n = Number(v); return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : fb; }

function cleanLayout() {
  const o = (obj, d) => ({
    x: layoutNum(obj && obj.x, 0, 100, d.x),
    y: layoutNum(obj && obj.y, 0, 100, d.y),
    scale: layoutNum(obj && obj.scale, 0.2, 2, d.scale),
  });
  const f = dueloLayout.fighters || {};
  return {
    score: o(dueloLayout.score, DUELO_LAYOUT_DEFAULT.score),
    flavioHud: o(dueloLayout.flavioHud, DUELO_LAYOUT_DEFAULT.flavioHud),
    lulaHud: o(dueloLayout.lulaHud, DUELO_LAYOUT_DEFAULT.lulaHud),
    flavioGifts: o(dueloLayout.flavioGifts, DUELO_LAYOUT_DEFAULT.flavioGifts),
    lulaGifts: o(dueloLayout.lulaGifts, DUELO_LAYOUT_DEFAULT.lulaGifts),
    fighters: {
      y: layoutNum(f.y, 0, 100, 20),
      scale: layoutNum(f.scale, 0.2, 2, 0.9),
      gap: layoutNum(f.gap, 0, 30, 9),
    },
  };
}

function syncBlock(key) {
  const b = document.querySelector('.dl-block[data-key="' + key + '"]');
  const el = dueloLayout[key] || {};
  if (b) { b.style.left = (el.x || 0) + "%"; b.style.top = (el.y || 0) + "%"; }
  const ix = document.getElementById("dl-" + key + "-x");
  const iy = document.getElementById("dl-" + key + "-y");
  const is = document.getElementById("dl-" + key + "-s");
  if (ix) ix.value = Math.round(el.x || 0);
  if (iy) iy.value = Math.round(el.y || 0);
  if (is) is.value = (el.scale || 1).toFixed(2);
  const fy = document.getElementById("dl-fighters-y");
  const fs = document.getElementById("dl-fighters-s");
  const fg = document.getElementById("dl-fighters-g");
  if (fy) fy.value = Math.round((dueloLayout.fighters && dueloLayout.fighters.y) || 20);
  if (fs) fs.value = ((dueloLayout.fighters && dueloLayout.fighters.scale) || 0.9).toFixed(2);
  if (fg) fg.value = ((dueloLayout.fighters && dueloLayout.fighters.gap) || 9);
}

function syncAll() { DUELO_LAYOUT_ITEMS.forEach((i) => syncBlock(i.key)); }

function renderLayoutEditor() {
  const preview = document.getElementById("dlPreview");
  const ctrl = document.getElementById("dlControls");
  if (!preview || !ctrl) return;
  const layoutItems = DUELO_LAYOUT_ITEMS.filter((it) => !(dueloGameMode === "hp_new" && (it.key === "flavioHud" || it.key === "lulaHud")));
  preview.querySelectorAll(".dl-block").forEach((b) => b.remove());
  layoutItems.forEach((it) => {
    const b = document.createElement("div");
    b.className = "dl-block";
    b.dataset.key = it.key;
    b.textContent = it.label;
    preview.appendChild(b);
  });
  syncAll();

  let html = "";
  const itemLine = (it) => `<div class="dl-line">
      <label class="dl-lbl">${it.label}</label>
      <input type="number" class="form-control" id="dl-${it.key}-x" min="0" max="100"> X
      <input type="number" class="form-control" id="dl-${it.key}-y" min="0" max="100"> Y
      <input type="number" step="0.05" class="form-control" id="dl-${it.key}-s" min="0.2" max="2"> Esc
      <span class="dl-nudge">
        <button class="duelo-btn duelo-btn--neutral" data-nudge="${it.key}" data-dir="left">←</button>
        <button class="duelo-btn duelo-btn--neutral" data-nudge="${it.key}" data-dir="up">↑</button>
        <button class="duelo-btn duelo-btn--neutral" data-nudge="${it.key}" data-dir="down">↓</button>
        <button class="duelo-btn duelo-btn--neutral" data-nudge="${it.key}" data-dir="right">→</button>
        <button class="duelo-btn duelo-btn--warning" data-reset="${it.key}">Reset</button>
      </span>
    </div>`;
  html += layoutItems.map(itemLine).join("");
  html += `<div class="dl-line">
      <label class="dl-lbl">PERSONAGENS</label>
      <input type="number" class="form-control" id="dl-fighters-y" min="0" max="100"> Y
      <input type="number" step="0.05" class="form-control" id="dl-fighters-s" min="0.2" max="2"> Esc
      <input type="number" class="form-control" id="dl-fighters-g" min="0" max="30"> Gap
      <span class="dl-nudge"><button class="duelo-btn duelo-btn--warning" data-reset="fighters">Reset</button></span>
    </div>`;
  ctrl.innerHTML = html;

  ctrl.querySelectorAll("input").forEach((inp) => {
    inp.addEventListener("change", () => {
      const id = inp.id;
      const m = id.match(/^dl-(.+)-([xy])$/);
      if (m && dueloLayout[m[1]]) { dueloLayout[m[1]][m[2]] = layoutNum(inp.value, 0, 100, dueloLayout[m[1]][m[2]]); }
      const ms = id.match(/^dl-(.+)-s$/);
      if (ms && dueloLayout[ms[1]]) { dueloLayout[ms[1]].scale = layoutNum(inp.value, 0.2, 2, dueloLayout[ms[1]].scale); }
      if (id === "dl-fighters-y") dueloLayout.fighters.y = layoutNum(inp.value, 0, 100, 20);
      if (id === "dl-fighters-s") dueloLayout.fighters.scale = layoutNum(inp.value, 0.2, 2, 0.9);
      if (id === "dl-fighters-g") dueloLayout.fighters.gap = layoutNum(inp.value, 0, 30, 9);
      syncAll();
      dueloQuickSave();
    });
  });
  ctrl.querySelectorAll("[data-nudge]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const key = btn.getAttribute("data-nudge");
      const dir = btn.getAttribute("data-dir");
      const el = dueloLayout[key] || {};
      if (dir === "left") el.x = layoutNum((el.x || 0) - 1, 0, 100, 0);
      if (dir === "right") el.x = layoutNum((el.x || 0) + 1, 0, 100, 0);
      if (dir === "up") el.y = layoutNum((el.y || 0) - 1, 0, 100, 0);
      if (dir === "down") el.y = layoutNum((el.y || 0) + 1, 0, 100, 0);
      syncBlock(key);
      dueloQuickSave();
    });
  });
  ctrl.querySelectorAll("[data-reset]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const key = btn.getAttribute("data-reset");
      dueloLayout[key] = JSON.parse(JSON.stringify(DUELO_LAYOUT_DEFAULT[key]));
      syncAll();
      dueloQuickSave();
    });
  });

  // Arrastar blocos na prévia
  preview.querySelectorAll(".dl-block").forEach((b) => {
    b.addEventListener("pointerdown", (e) => {
      e.preventDefault();
      const key = b.getAttribute("data-key");
      const rect = preview.getBoundingClientRect();
      const startX = e.clientX, startY = e.clientY;
      const el = dueloLayout[key] || {};
      const ox = el.x || 0, oy = el.y || 0;
      function move(ev) {
        const dx = ((ev.clientX - startX) / rect.width) * 100;
        const dy = ((ev.clientY - startY) / rect.height) * 100;
        el.x = layoutNum(ox + dx, 0, 100, 0);
        el.y = layoutNum(oy + dy, 0, 100, 0);
        syncBlock(key);
      }
      function up() { window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", up); dueloQuickSave(); }
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", up);
    });
  });
}

function dueloQuickSave() { if (dueloHydrated) dueloSaver.schedule(); }

async function dueloSaveConfig() { return dueloSaver.flush(); }

async function dueloStart() {
  try {
    const settings = readDueloSettings();
    await dueloSaver.flush();
    const data = await dueloRequest("/api/duelo/start", { gifts: dueloConfiguredGifts(), settings });
    setDueloStatusButtons(data.active);
    dueloMsg(data.success ? "Área ativa!" : (data.error || "Erro"));
  } catch (e) { dueloMsg("Erro de rede: " + e.message); }
}

async function dueloStop() {
  try {
    await dueloSaver.flush();
    const data = await dueloRequest("/api/duelo/stop");
    setDueloStatusButtons(data.active);
    dueloMsg(data.success ? "Área desativada." : (data.error || "Erro"));
  } catch (e) { dueloMsg("Erro de rede: " + e.message); }
}

async function dueloResetRound() {
  if (!confirm("Reiniciar a batalha? Votos/vitórias são mantidos.")) return;
  try {
    const data = await apiFetch("/api/duelo/reset-round", { method: "POST" });
    dueloMsg(data.success ? "Batalha reiniciada (pontos mantidos)." : (data.error || "Erro"));
  } catch (e) { dueloMsg("Erro de rede: " + e.message); }
}

async function dueloNewMatch() {
  if (!confirm("Reiniciar a partida atual? Votos e debates voltam a zero.")) return;
  try {
    const data = await apiFetch("/api/duelo/new-match", { method: "POST" });
    dueloMsg(data.success ? "Partida reiniciada (votos e debates zerados)." : (data.error || "Erro"));
  } catch (e) { dueloMsg("Erro de rede: " + e.message); }
}

async function dueloTest(attacker, action, combo) {
  try {
    await apiFetch("/api/duelo/test", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ attacker, action, combo: combo || 1 }),
    });
  } catch (e) { dueloMsg("Erro no teste: " + e.message); }
}

async function dueloTestSup(supporter) {
  try {
    await apiFetch("/api/duelo/test", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ supporter }),
    });
  } catch (e) { dueloMsg("Erro no teste: " + e.message); }
}

async function dueloTestSpecial(special) {
  try {
    await apiFetch("/api/duelo/test", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ special }),
    });
  } catch (e) { dueloMsg("Erro no teste: " + e.message); }
}
