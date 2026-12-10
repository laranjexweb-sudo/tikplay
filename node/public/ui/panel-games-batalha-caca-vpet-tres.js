// ---------------- BATALHA ----------------
let battleState = { active: false, duration: 180, remaining: 0, leaders: null, last_action: null };
let battleRanking = { taps: [], coins: [] };

function fmtTimeBattle(sec) {
  const s = Math.max(0, sec || 0);
  const m = Math.floor(s / 60);
  const r = s % 60;
  return String(m).padStart(2, "0") + ":" + String(r).padStart(2, "0");
}

function battleAvatarHtml(url) {
  if (!url) return "";
  return `<img src="${esc(url)}" style="width:26px;height:26px;border-radius:50%;object-fit:cover;margin-right:6px;vertical-align:middle" onerror="this.style.display='none'">`;
}

function handleBattleMsg(msg) {
  if (msg.type === "battle_tick" || msg.type === "battle_state") {
    if (msg.active !== undefined) battleState.active = !!msg.active;
    if (msg.remaining !== undefined) battleState.remaining = msg.remaining;
    if (msg.duration !== undefined) battleState.duration = msg.duration;
    if (msg.leaders !== undefined) battleState.leaders = msg.leaders;
    if (msg.last_action) battleState.last_action = msg.last_action;
    renderBattle();
  } else if (msg.type === "battle_action") {
    battleState.last_action = msg;
    renderBattle();
  } else if (msg.type === "battle_round_end") {
    battleState.active = false;
    battleState.remaining = 0;
    battleState.last_winners = msg;
    renderBattle();
  } else if (msg.type === "battle_ranking") {
    battleRanking = msg || { taps: [], coins: [] };
    renderBattleRanking();
  }
}

async function loadBattleState() {
  try {
    const data = await apiFetch("/api/battle/state");
    if (data.success) {
      if (data.battle) Object.assign(battleState, data.battle);
      battleRanking = data.ranking || { taps: [], coins: [] };
      renderBattle();
    }
  } catch (e) {}
}

function renderBattle() {
  const timer = document.getElementById("battleTimer");
  if (timer) timer.textContent = fmtTimeBattle(battleState.remaining);
  const action = document.getElementById("battleAction");
  if (action && battleState.last_action) {
    const la = battleState.last_action;
    action.textContent = `${la.nickname || la.user} enviou ${la.count} ${la.type === "coin" ? "Moedas 🪙" : "Taps ❤"}`;
  }
  const bs = document.getElementById("btnBattleStart");
  const bp = document.getElementById("btnBattleStop");
  if (bs) bs.disabled = !!battleState.active || window.lastStateStr !== "connected";
  if (bp) bp.disabled = !battleState.active;
  renderBattleLeader();
  renderBattleRanking();
}

function renderBattleLeader() {
  const elCoin = document.getElementById("battleCoinLeader");
  const elTap = document.getElementById("battleTapLeader");
  const c = battleState.leaders && battleState.leaders.coin;
  const t = battleState.leaders && battleState.leaders.tap;
  if (elCoin) elCoin.innerHTML = c ? `${battleAvatarHtml(c.avatar)}<b>${esc(c.nickname)}</b> — ${c.coins} 🪙` : "<span class='text-secondary'>Ninguém ainda</span>";
  if (elTap) elTap.innerHTML = t ? `${battleAvatarHtml(t.avatar)}<b>${esc(t.nickname)}</b> — ${t.taps} ❤` : "<span class='text-secondary'>Ninguém ainda</span>";
}

function renderBattleRanking() {
  const listCoin = document.getElementById("battleCoinRanking");
  const listTap = document.getElementById("battleTapRanking");
  const medal = (i) => ["🥇", "🥈", "🥉"][i] || `${i + 1}º`;
  if (listCoin) listCoin.innerHTML = battleRanking.coins.map((r, i) => `<div class="p-1" style="font-size:0.85rem">${medal(i)} ${battleAvatarHtml(r.avatar)}${esc(r.nickname || r.user)} — <b>${r.coins}</b> 🪙</div>`).join("") || "<span class='text-secondary' style='font-size:0.8rem'>Ninguém ainda</span>";
  if (listTap) listTap.innerHTML = battleRanking.taps.map((r, i) => `<div class="p-1" style="font-size:0.85rem">${medal(i)} ${battleAvatarHtml(r.avatar)}${esc(r.nickname || r.user)} — <b>${r.taps}</b> ❤</div>`).join("") || "<span class='text-secondary' style='font-size:0.8rem'>Ninguém ainda</span>";
}

async function startBattle() {
  const dur = parseInt(document.getElementById("battleDuration").value, 10) || 180;
  const data = await apiFetch("/api/battle/start", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ duration: dur }),
  });
  if (data.success) addLog("[Batalha] Rodada iniciada!");
  else addLog(`[Batalha] [!] ${data.error || "Erro"}`);
}

async function stopBattle() {
  const data = await apiFetch("/api/battle/stop", { method: "POST" });
  if (data.success) addLog("[Batalha] Rodada finalizada.");
}

async function resetBattle() {
  if (!confirm("Resetar o ranking geral da BATALHA?")) return;
  const data = await apiFetch("/api/battle/reset", { method: "POST" });
  if (data.success) { battleRanking = { taps: [], coins: [] }; renderBattleRanking(); addLog("[Batalha] Ranking resetado."); }
}

let bhPage = 1;
async function loadBattleHistory(page) {
  bhPage = Math.max(1, page || 1);
  const params = new URLSearchParams({ page: bhPage, pageSize: 10 });
  const s = (document.getElementById("bhSearch").value || "").trim();
  const room = (document.getElementById("bhRoom").value || "").trim();
  const from = document.getElementById("bhFrom").value;
  const to = document.getElementById("bhTo").value;
  if (s) params.set("search", s);
  if (room) params.set("room", room);
  if (from) params.set("from", from);
  if (to) params.set("to", to);
  try {
    const data = await apiFetch("/api/battle/history?" + params.toString());
    if (data.success) renderBattleHistory(data);
  } catch (e) {}
}

function battleAvatarSmall(url) {
  if (!url) return "";
  return `<img src="${esc(url)}" style="width:26px;height:26px;border-radius:50%;object-fit:cover;margin-right:6px;vertical-align:middle" onerror="this.style.display='none'">`;
}

function renderBattleHistory(data) {
  const tbody = document.getElementById("battleHistoryBody");
  const items = data.items || [];
  if (!items.length) {
    tbody.innerHTML = '<tr><td colspan="5" class="text-center text-secondary py-3">Nenhuma batalha encontrada.</td></tr>';
  } else {
    tbody.innerHTML = items.map(r => {
      const dt = String(r.started_at || "").replace("T", " ").slice(0, 16);
      const dur = Math.round((r.duration_s || 0) / 60) + "min";
      const tap = r.winner_tap_user ? `${battleAvatarSmall(r.winner_tap_avatar)}<b>${esc(r.winner_tap_nickname || r.winner_tap_user)}</b>` : "-";
      const coin = r.winner_coin_user ? `${battleAvatarSmall(r.winner_coin_avatar)}<b>${esc(r.winner_coin_nickname || r.winner_coin_user)}</b>` : "-";
      const room = r.room_id ? `<code style="font-size:0.7rem">${esc(String(r.room_id).slice(-6))}</code>` : "-";
      return `<tr><td>${esc(dt)}</td><td>${room}</td><td>${esc(dur)}</td><td>${tap}</td><td>${coin}</td></tr>`;
    }).join("");
  }
  const total = data.total || 0;
  document.getElementById("bhInfo").textContent = `Página ${data.page} de ${Math.max(1, Math.ceil(total / data.pageSize))} · ${total} batalhas`;
  document.getElementById("bhPrev").disabled = data.page <= 1;
  document.getElementById("bhNext").disabled = data.page * data.pageSize >= total;
}

async function loadBattleReport() {
  const room = (document.getElementById("bhRoom").value || "").trim();
  const el = document.getElementById("bhReport");
  if (!room) { el.textContent = "Digite um Room ID para ver o resumo da live."; return; }
  el.textContent = "Buscando resumo...";
  try {
    const data = await apiFetch(`/api/battle/report?room_id=${encodeURIComponent(room)}`);
    if (data.success && data.report) {
      const r = data.report;
      const top = (arr, icon) => arr.map(w => `${esc(w.nickname || w.user)} (${w.wins}🏆)`).join(", ") || "-";
      el.textContent = `Live ${r.room_id}: ${r.battles} batalhas · ${r.users} participantes · ${r.total_taps} taps · ${r.total_coins} moedas. Top TAP: ${top(r.top_tap_winners, "❤")} | Top MOEDA: ${top(r.top_coin_winners, "🟡")}`;
    } else {
      el.textContent = data.error || "Erro ao gerar relatório.";
    }
  } catch (e) {
    el.textContent = "Erro de rede: " + e.message;
  }
}

// ---------------- Caça Palavras ----------------
let cacaState = { active: false, board: [], words: [], found_count: 0, total: 0, finished: false };
let cacaRecentEvents = [];
let cacaConfigHydrated = false;

function onCacaCmdMode() {
  const mode = document.getElementById("cacaCmdMode").value;
  document.getElementById("cacaPrefixRow").style.display = mode === "prefix" ? "flex" : "none";
}

function onCacaAnswerMode() {
  const mode = document.getElementById("cacaAnswerMode").value;
  document.getElementById("cacaCoordinateOptions").hidden = mode === "word";
}

const CACA_DISPLAY_PRESETS = {
  vertical: { safe_top: 13, safe_bottom: 22, safe_left: 4, safe_right: 4 },
  landscape: { safe_top: 8, safe_bottom: 12, safe_left: 5, safe_right: 5 },
};
const CACA_DISPLAY_FIELDS = ["safe_top", "safe_bottom", "safe_left", "safe_right"];
function cacaDisplayRead() {
  const preset = document.getElementById("cacaDisplayPreset").value;
  const inputs = { safe_top: "cacaSafeTop", safe_bottom: "cacaSafeBottom", safe_left: "cacaSafeLeft", safe_right: "cacaSafeRight" };
  return { preset, ...Object.fromEntries(CACA_DISPLAY_FIELDS.map(key => [key, Number(document.getElementById(inputs[key]).value)])) };
}

function renderCacaDisplayPreview() {
  const display = cacaDisplayRead();
  const frame = document.getElementById("cacaSafePreviewFrame");
  if (!frame) return;
  frame.dataset.layout = display.preset;
  document.getElementById("cacaDisplayRatio").textContent = display.preset === "landscape" ? "16:9" : display.preset === "custom" ? "Personalizado" : "9:16";
  const area = document.getElementById("cacaSafePreviewArea");
  area.style.setProperty("--caca-preview-top", `${display.safe_top}%`);
  area.style.setProperty("--caca-preview-bottom", `${display.safe_bottom}%`);
  area.style.setProperty("--caca-preview-left", `${display.safe_left}%`);
  area.style.setProperty("--caca-preview-right", `${display.safe_right}%`);
  for (const key of CACA_DISPLAY_FIELDS) {
    const suffix = key.slice("safe_".length);
    const fieldId = `cacaSafe${suffix[0].toUpperCase()}${suffix.slice(1)}`;
    const output = document.getElementById(`${fieldId}Value`);
    if (output) output.value = `${display[key]}%`;
  }
}

function onCacaDisplayPreset() {
  const preset = document.getElementById("cacaDisplayPreset").value;
  document.getElementById("cacaSafeSettings").open = preset === "custom";
  if (CACA_DISPLAY_PRESETS[preset]) {
    for (const [key, value] of Object.entries(CACA_DISPLAY_PRESETS[preset])) {
      const suffix = key.slice("safe_".length);
      document.getElementById(`cacaSafe${suffix[0].toUpperCase()}${suffix.slice(1)}`).value = String(value);
    }
  }
  renderCacaDisplayPreview();
  if (cacaConfigHydrated) cacaSaver.schedule(500);
}

function onCacaDisplayMargin() {
  document.getElementById("cacaDisplayPreset").value = "custom";
  document.getElementById("cacaSafeSettings").open = true;
  renderCacaDisplayPreview();
  if (cacaConfigHydrated) cacaSaver.schedule(500);
}

function loadCacaDisplay(display) {
  const value = display && typeof display === "object" ? display : { preset: "vertical", ...CACA_DISPLAY_PRESETS.vertical };
  document.getElementById("cacaDisplayPreset").value = ["vertical", "landscape", "custom"].includes(value.preset) ? value.preset : "vertical";
  document.getElementById("cacaSafeSettings").open = value.preset === "custom";
  for (const key of CACA_DISPLAY_FIELDS) {
    const suffix = key.slice("safe_".length);
    const fallback = CACA_DISPLAY_PRESETS[value.preset]?.[key] ?? CACA_DISPLAY_PRESETS.vertical[key];
    document.getElementById(`cacaSafe${suffix[0].toUpperCase()}${suffix.slice(1)}`).value = String(Number.isFinite(Number(value[key])) ? value[key] : fallback);
  }
  renderCacaDisplayPreview();
}

async function saveCacaConfig() { return cacaSaver.flush(); }

async function startCaca() {
  const count = parseInt(document.getElementById("cacaCount").value, 10) || 10;
  await saveCacaConfig();
  try {
    const data = await apiFetch("/api/caca/start", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ count }),
    });
    if (data.success) {
      addLog("[CaçaPalavras] Nova grade gerada!");
      cacaRecentEvents = [];
      cacaState = { ...cacaState, active: true, finished: false, found_count: 0 };
      renderCaca();
      loadCacaState();
    }
    else addLog(`[CaçaPalavras] [!] ${data.error}`);
  } catch (err) {
    addLog(`[CaçaPalavras] [!] Erro de rede: ${err.message}`);
  }
}

async function stopCaca() {
  try {
    const data = await apiFetch("/api/caca/stop", { method: "POST" });
    if (data.success) {
      addLog("[CaçaPalavras] Jogo encerrado.");
      cacaRecentEvents = [];
      cacaState = { ...cacaState, active: false, finished: false };
      renderCaca();
      loadCacaState();
    }
    else addLog(`[CaçaPalavras] [!] ${data.error}`);
  } catch (err) {
    addLog(`[CaçaPalavras] [!] Erro de rede: ${err.message}`);
  }
}

async function revealCaca(start, end) {
  try {
    await apiFetch("/api/caca/reveal", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ start, end }),
    });
  } catch (e) {}
}

function renderCacaWords() {
  const list = document.getElementById("cacaWordsList");
  if (!list) return;
  const words = Array.isArray(cacaState.words) ? cacaState.words : [];
  const wordsCount = document.getElementById("cacaWordsCount");
  if (wordsCount) wordsCount.textContent = words.length;
  if (!words.length) {
    list.innerHTML = '<div class="tp-game-hub__empty">Inicie uma rodada para ver as palavras.</div>';
    renderCacaRecentHits();
    return;
  }
  list.innerHTML = words.map(w => {
    const found = Boolean(w.found);
    const manual = found && String(w.finder || "").toLowerCase() === "streamer";
    const state = found ? (manual ? "manual" : "found") : "pending";
    const label = found ? (manual ? "Revelada manualmente" : "Encontrada") : "Não encontrada";
    const finder = found && !manual && (w.finder_nickname || w.finder) ? `<span class="tp-game-hub__word-finder">Por ${esc(w.finder_nickname || w.finder)}</span>` : "";
    const manualLabel = manual ? '<span class="tp-game-hub__word-finder">Pelo streamer</span>' : "";
    const disabled = found || !cacaState.active ? "disabled" : "";
    return `<button type="button" class="tp-game-hub__word-card" data-state="${state}" onclick="revealCaca('${esc(w.start)}','${esc(w.end)}')" title="Revelar manualmente" aria-label="Revelar ${esc(w.text)}, coordenadas ${esc(w.start)} a ${esc(w.end)}" ${disabled}><span class="tp-game-hub__word-main"><strong>${esc(w.text)}</strong><span>${esc(w.start)}:${esc(w.end)}</span></span><span class="tp-game-hub__word-meta"><span class="tp-game-hub__word-status">${label}</span>${finder}${manualLabel}</span></button>`;
  }).join("");
  renderCacaRecentHits();
}

function renderCacaRecentHits() {
  const list = document.getElementById("cacaRecentHits");
  if (!list) return;
  const count = document.getElementById("cacaRecentCount");
  const eventHits = cacaRecentEvents.slice(-5).reverse();
  const fallbackHits = (Array.isArray(cacaState.words) ? cacaState.words : []).filter(word => word.found).slice(-5).reverse().map(word => ({
    id: word.id, word: word.text, nickname: word.finder_nickname || word.finder || "Participante", finder: word.finder
  }));
  const hits = eventHits.length ? eventHits : fallbackHits;
  if (count) count.textContent = hits.length;
  if (!hits.length) {
    list.innerHTML = '<div class="tp-game-hub__empty">Os acertos aparecem aqui durante a rodada.</div>';
    return;
  }
  list.innerHTML = hits.map(hit => {
    const manual = String(hit.finder || "").toLowerCase() === "streamer";
    return `<div class="tp-game-hub__recent-hit" data-state="${manual ? "manual" : "found"}"><span class="tp-game-hub__recent-mark" aria-hidden="true">${manual ? "✦" : "✓"}</span><span class="tp-game-hub__recent-copy"><strong>${esc(hit.word || "Palavra")}</strong><small>${manual ? "Revelada pelo streamer" : `Encontrada por ${esc(hit.nickname || hit.finder || "Participante")}`}</small></span></div>`;
  }).join("");
}

function renderCaca() {
  const countInput = document.getElementById("cacaCount");
  const selectedCount = Math.max(4, Math.min(16, parseInt(countInput?.value, 10) || 10));
  if (countInput) countInput.value = String(selectedCount);
  const hasRound = Boolean(cacaState.active || cacaState.finished || (Array.isArray(cacaState.words) && cacaState.words.length));
  const total = hasRound ? (Number(cacaState.total) || 0) : selectedCount;
  const found = Number(cacaState.found_count) || 0;
  const phase = cacaState.active ? "running" : cacaState.finished ? "finished" : "stopped";
  const operation = document.getElementById("cacaOperationCard");
  if (operation) operation.dataset.state = phase;
  const foundNode = document.getElementById("cacaFound");
  const totalNode = document.getElementById("cacaTotal");
  const statusNode = document.getElementById("cacaStatus");
  const progress = document.getElementById("cacaProgressTrack");
  const progressFill = document.getElementById("cacaProgressFill");
  const progressCaption = document.getElementById("cacaProgressCaption");
  const countDisplay = document.getElementById("cacaCountDisplay");
  const countStepper = countDisplay?.parentElement;
  const countDown = document.getElementById("cacaCountDown");
  const countUp = document.getElementById("cacaCountUp");
  if (countDisplay) countDisplay.textContent = String(selectedCount);
  if (countStepper) countStepper.setAttribute("aria-valuenow", String(selectedCount));
  if (countDown) countDown.disabled = selectedCount <= 4;
  if (countUp) countUp.disabled = selectedCount >= 16;
  if (foundNode) foundNode.textContent = found;
  if (totalNode) totalNode.textContent = total;
  if (statusNode) statusNode.textContent = phase === "running" ? "Em andamento" : phase === "finished" ? "Finalizada" : "Parada";
  if (progress) {
    progress.setAttribute("aria-valuemax", String(total));
    progress.setAttribute("aria-valuenow", String(Math.min(found, total)));
  }
  if (progressFill) progressFill.style.width = `${total ? Math.min(100, found / total * 100) : 0}%`;
  if (progressCaption) progressCaption.textContent = `${found} de ${total}`;
  const bs = document.getElementById("btnCacaStart");
  const bp = document.getElementById("btnCacaStop");
  if (bs) bs.disabled = (!!cacaState.active && !cacaState.finished) || window.lastStateStr !== "connected";
  if (bp) bp.disabled = !cacaState.active;
  renderCacaWords();
}

function adjustCacaCount(delta) {
  const countInput = document.getElementById("cacaCount");
  if (!countInput) return;
  const current = parseInt(countInput.value, 10) || 10;
  countInput.value = String(Math.max(4, Math.min(16, current + Number(delta || 0))));
  renderCaca();
}

function handleCacaMsg(msg) {
  if (msg.type === "caca_state") { cacaState = msg; renderCaca(); }
  else if (msg.type === "caca_word_found") {
    cacaRecentEvents.push({ id: msg.id, word: msg.word, finder: msg.finder, nickname: msg.nickname });
    cacaRecentEvents = cacaRecentEvents.slice(-5);
    renderCacaWords();
  }
  else if (msg.type === "caca_finished") { cacaState.finished = true; renderCaca(); }
}


async function cacaPublicAction(copy) {
  const status = document.getElementById("cacaPublicStatus");
  const opened = copy ? null : window.open("about:blank", "_blank");
  if (opened) opened.opener = null;
  try {
    let url = technicalSourceCache.get("/caca-palavra");
    if (!url) {
      const data = await apiFetch("/api/game/room-link", { method: "POST" });
      if (!data.success) throw Error(data.error || "Link público indisponível.");
      url = new URL("/caca-palavra", location.origin);
      url.searchParams.set("room", data.room);
      url.searchParams.set("tk", data.token);
      technicalSourceCache.set("/caca-palavra", url);
    }
    refreshTechnicalPreviews();
    if (copy) {
      await navigator.clipboard.writeText(url.href);
      status.textContent = "Link público copiado.";
    } else if (opened) {
      opened.location.href = url.href;
      status.textContent = "Tela pública aberta.";
    } else throw Error("Permita abrir a tela pública no navegador.");
  } catch (error) {
    if (opened) opened.close();
    status.textContent = error.message;
  }
}

function cacaSourceAction(button, copy) {
  return technicalSourceAction(button.closest("[data-source-path]"), copy);
}

async function loadCacaState() {
  try {
    const data = await apiFetch("/api/caca/state");
    if (data.success) { cacaState = data; renderCaca(); }
  } catch (e) {}
}

async function loadCacaConfig() {
  try {
    const data = await apiFetch("/api/caca/config");
    if (!data.success) return;
    document.getElementById("cacaAnswerMode").value = ["word", "coordinates", "both"].includes(data.answer_mode) ? data.answer_mode : "both";
    document.getElementById("cacaShowRanking").checked = data.show_ranking !== false;
    document.getElementById("cacaPrefix").value = data.prefix || "";
    document.getElementById("cacaCmdMode").value = data.prefix ? "prefix" : "plain";
    loadCacaDisplay(data.display);
    onCacaAnswerMode();
    onCacaCmdMode();
  } catch (e) {} finally { cacaConfigHydrated = true; }
}

// ---------------- Bichinho Virtual ----------------
let vpetPanelState = { active: false, phase: "ovo-estelar", level: 0, hunger: 100, energy: 100, xp: 0, xp_next: 0, hatch_points: 0, hatch_need: 1000, batalhas_disponiveis: 0, bag_max: 3, battle_wins: 0 };

function vpetPhaseName(p) {
  const m = {
    "ovo-estelar": "OVO ESTELAR", "filhote": "FILHOTE", "guardiao": "GUARDIÃO",
    "guerreiro": "GUERREIRO", "lorde": "LORDE", "divindade": "DIVINDADE",
  };
  return m[p] || "OVO ESTELAR";
}

function renderVpet() {
  document.getElementById("vpetPhase").textContent = `${vpetPhaseName(vpetPanelState.phase)} (Nível ${vpetPanelState.level ?? 0})`;
  document.getElementById("vpetHunger").textContent = Math.round(vpetPanelState.hunger ?? 100);
  document.getElementById("vpetEnergy").textContent = Math.round(vpetPanelState.energy ?? 100);
  document.getElementById("vpetXp").textContent = `${vpetPanelState.xp || 0}${vpetPanelState.xp_next ? "/" + vpetPanelState.xp_next : ""}`;
  document.getElementById("vpetWins").textContent = vpetPanelState.battle_wins || 0;
  const bagEl = document.getElementById("vpetBag");
  if (bagEl) bagEl.textContent = `${vpetPanelState.batalhas_disponiveis || 0}/${vpetPanelState.bag_max || 3}`;
  const hatchEl = document.getElementById("vpetHatch");
  if (hatchEl) hatchEl.textContent = `${vpetPanelState.hatch_points || 0}/${vpetPanelState.hatch_need || 1000}`;
  const bt = document.getElementById("btnVpetToggle");
  if (bt) {
    const active = !!vpetPanelState.active;
    bt.disabled = window.lastStateStr !== "connected";
    bt.textContent = active ? "Pausar Mascote" : "Iniciar Mascote";
    bt.className = "btn btn-nb flex-fill " + (active ? "btn-danger" : "btn-primary");
  }
  const chk = document.getElementById("chkAssistant");
  if (chk) {
    chk.disabled = !vpetPanelState.active;
    chk.checked = !!vpetPanelState.assistant_mode;
  }
  const bb = document.getElementById("btnVpetBattle");
  if (bb) {
    const isEgg = (vpetPanelState.level ?? 0) < 1;
    const hasBag = (vpetPanelState.batalhas_disponiveis || 0) >= 1;
    const canBattle = !!vpetPanelState.active && !isEgg && hasBag;
    bb.disabled = !canBattle;
    bb.title = canBattle
      ? "Invocar o boss (consome 1 batalha da mochila)"
      : (isEgg ? "O ovo ainda não chocou — use #chocar ou presentes" : (hasBag ? "Ative o Bichinho primeiro" : "Nenhuma batalha na mochila — aguarde 15 min ou use !abrirportal"));
  }
}

function handleVpetMsg(msg) {
  if (msg.type === "vpet_state") {
    vpetPanelState = msg;
    renderVpet();
  } else if (msg.type === "vpet_bag") {
    vpetPanelState.batalhas_disponiveis = msg.batalhas_disponiveis ?? 0;
    vpetPanelState.bag_max = msg.max || 3;
    renderVpet();
  } else if (msg.type === "vpet_evolve") {
    vpetPanelState.phase = msg.phase;
    vpetPanelState.level = msg.level;
    vpetPanelState.xp = msg.xp || 0;
    vpetPanelState.xp_next = msg.xp_next || 0;
    renderVpet();
  } else if (msg.type === "vpet_battle_end") {
    if (msg.state) { vpetPanelState = msg.state; renderVpet(); }
  }
}

async function vpetLoadState() {
  try {
    const data = await apiFetch("/api/vpet/state");
    if (data.success) { vpetPanelState = data; renderVpet(); }
  } catch (e) {}
}

async function vpetToggle() {
  const active = !!vpetPanelState.active;
  if (active) {
    const b = (vpetPanelState.battle && vpetPanelState.battle.state) || "idle";
    if (b === "fight" || b === "countdown") {
      if (!confirm("⚠️ VOCÊ ESTÁ EM UMA LUTA CONTRA O BOSS!\n\nPausar agora CANCELARÁ a batalha em andamento. Deseja continuar?")) return;
    } else {
      if (!confirm("Pausar o mascote? Fome/Energia param de decair, mas o progresso é mantido.")) return;
    }
    await vpetStop();
  } else {
    await vpetStart();
  }
}

async function vpetAssistantMode(on) {
  try {
    const data = await apiFetch("/api/vpet/assistant_mode", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ enabled: !!on }),
    });
    if (data.success) addLog("[Bichinho] Modo Assistente " + (on ? "ATIVADO" : "desativado"));
    else addLog(`[Bichinho] [!] ${data.error}`);
  } catch (err) {
    addLog(`[Bichinho] [!] Erro de rede: ${err.message}`);
  }
}

async function vpetStart() {
  try {
    const data = await apiFetch("/api/vpet/start", { method: "POST" });
    if (data.success) addLog("[Bichinho] Mascote ativado!");
    else addLog(`[Bichinho] [!] ${data.error}`);
  } catch (err) {
    addLog(`[Bichinho] [!] Erro de rede: ${err.message}`);
  }
}

async function vpetStop() {
  try {
    const data = await apiFetch("/api/vpet/stop", { method: "POST" });
    if (data.success) addLog("[Bichinho] Mascote desativado.");
    else addLog(`[Bichinho] [!] ${data.error}`);
  } catch (err) {
    addLog(`[Bichinho] [!] Erro de rede: ${err.message}`);
  }
}

async function vpetBattle() {
  try {
    const data = await apiFetch("/api/vpet/battle/start", { method: "POST" });
    if (data.success) addLog("[Bichinho] Boss invocado!");
    else addLog(`[Bichinho] [!] ${data.error}`);
  } catch (err) {
    addLog(`[Bichinho] [!] Erro de rede: ${err.message}`);
  }
}

// ---------------- Jogo dos 3 Pontinhos ----------------
let tresPanelState = {
  active: false, round_id: 0, stage: 0, stage_remaining: 0, stage_time: 0, stage_points: 0,
  paused: false, finished: false, timeout: false, palavra: null, palavra_len: 0, first_letter: "",
  size_revealed: false, first_letter_revealed: false, dicas: [], winner: null, vip: null,
};

function fmtTresTimer(s) {
  s = Math.max(0, s || 0);
  const m = Math.floor(s / 60), sec = s % 60;
  return String(m).padStart(2, "0") + ":" + String(sec).padStart(2, "0");
}

function renderTres() {
  document.getElementById("tresRound").textContent = tresPanelState.round_id || "-";
  document.getElementById("tresStage").textContent = tresPanelState.active ? ("Dica " + (tresPanelState.stage || 0)) : "-";
  document.getElementById("tresTimer").textContent = tresPanelState.active ? fmtTresTimer(tresPanelState.stage_remaining) : "--:--";
  document.getElementById("tresPalavra").textContent = (tresPanelState.palavra || (tresPanelState.palavra_len ? "_".repeat(tresPanelState.palavra_len) : "-")).toUpperCase();
  const st = document.getElementById("tresStatus");
  if (tresPanelState.paused) st.textContent = "Pausado";
  else if (tresPanelState.finished) st.textContent = tresPanelState.timeout ? "Tempo esgotado" : (tresPanelState.winner ? "Vencedor: " + (tresPanelState.winner.nickname || tresPanelState.winner.user) : "Finalizado");
  else if (tresPanelState.active) st.textContent = "Rodando";
  else st.textContent = "Parado";
  const bs = document.getElementById("btnTresStart");
  const bp = document.getElementById("btnTresPause");
  const bq = document.getElementById("btnTresStop");
  if (bs) bs.disabled = !!tresPanelState.active || window.lastStateStr !== "connected";
  if (bp) bp.disabled = !tresPanelState.active || tresPanelState.paused;
  if (bq) bq.disabled = !tresPanelState.active;
}

function renderTresSummary() {
  for (let stage = 1; stage <= 3; stage++) {
    const value = document.getElementById("tresPts" + stage)?.value;
    const target = document.getElementById("tresSummaryPts" + stage);
    if (target) target.textContent = (value || "0") + " pts";
  }
  const ticket = document.getElementById("tresSummaryTicket");
  if (ticket) ticket.textContent = tresGiftTicketVal || "Livre";
}
document.querySelectorAll("#tab-tres input[type=number]").forEach(input => {
  input.addEventListener("input", renderTresSummary);
  input.addEventListener("change", renderTresSummary);
});

function handleTresMsg(msg) {
  if (msg.type === "tres_state") { tresPanelState = msg; renderTres(); }
  else if (msg.type === "tres_dica") {
    tresPanelState.stage = msg.stage;
    tresPanelState.stage_remaining = msg.remaining;
    renderTres();
  } else if (msg.type === "tres_tick") {
    tresPanelState.stage_remaining = msg.remaining;
    renderTres();
  } else if (msg.type === "tres_winner") {
    tresPanelState.finished = true;
    tresPanelState.winner = msg;
    renderTres();
    loadTresWeekly();
  } else if (msg.type === "tres_timeout") {
    tresPanelState.finished = true;
    tresPanelState.timeout = true;
    tresPanelState.palavra = msg.palavra;
    renderTres();
  } else if (msg.type === "tres_weekly") {
    renderTresWeekly(msg.weekly || []);
  }
}

function renderTresWeekly(list) {
  const el = document.getElementById("tresWeeklyList");
  if (!el) return;
  if (!list || !list.length) { el.textContent = "Ninguém acertou ainda esta semana."; return; }
  el.innerHTML = list.map((r, i) =>
    `<div class="kv"><strong>${i + 1}º ${esc(r.nickname || r.user)}</strong><span>${r.pontos} pts (${r.acertos} acerto${r.acertos > 1 ? "s" : ""})</span></div>`
  ).join("");
}

async function loadTresWeekly() {
  try {
    const data = await apiFetch("/api/tres/weekly");
    if (data.success) renderTresWeekly(data.weekly);
  } catch (e) {}
}

async function tresLoadState() {
  try {
    const data = await apiFetch("/api/tres/state");
    if (data.success) { tresPanelState = data; renderTres(); }
    loadTresWeekly();
  } catch (e) {}
}

function logTresUi(event, message, level = "info", code = null) {
  addLog({ text: message, category: level === "error" ? "error" : "game", level,
    game: "tres", event: `tres.ui.${event}`, source: "browser", code });
}

async function tresStart() {
  try {
    const data = await apiFetch("/api/tres/start", { method: "POST" });
    if (!data.success && !data.trace_id) logTresUi("start.failed", `[3 Dicas] ${data.error || "Falha ao solicitar início."}`, "error", "TRES_START_REQUEST_FAILED");
  } catch { logTresUi("start.network_failed", "[3 Dicas] Falha de rede ao solicitar o início.", "error", "TRES_START_NETWORK_FAILED"); }
}

async function tresPause() {
  try {
    const data = await apiFetch("/api/tres/pause", { method: "POST" });
    if (!data.success && !data.trace_id) logTresUi("pause.failed", `[3 Dicas] ${data.error || "Falha ao solicitar pausa."}`, "error", "TRES_PAUSE_REQUEST_FAILED");
  } catch { logTresUi("pause.network_failed", "[3 Dicas] Falha de rede ao solicitar pausa.", "error", "TRES_PAUSE_NETWORK_FAILED"); }
}

async function tresStop() {
  try {
    const data = await apiFetch("/api/tres/stop", { method: "POST" });
    if (!data.success && !data.trace_id) logTresUi("stop.failed", `[3 Dicas] ${data.error || "Falha ao solicitar parada."}`, "error", "TRES_STOP_REQUEST_FAILED");
  } catch { logTresUi("stop.network_failed", "[3 Dicas] Falha de rede ao solicitar parada.", "error", "TRES_STOP_NETWORK_FAILED"); }
}

async function tresReset() {
  try {
    const data = await apiFetch("/api/tres/reset", { method: "POST" });
    if (!data.success && !data.trace_id) logTresUi("reset.failed", `[3 Dicas] ${data.error || "Falha ao solicitar reset."}`, "error", "TRES_RESET_REQUEST_FAILED");
  } catch { logTresUi("reset.network_failed", "[3 Dicas] Falha de rede ao solicitar reset.", "error", "TRES_RESET_NETWORK_FAILED"); }
}

async function tresTest(action, extra) {
  try {
    const data = await apiFetch("/api/tres/test", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(Object.assign({ action }, extra || {})),
    });
    if (!data.success && !data.trace_id) logTresUi("test.failed", `[3 Dicas] ${(data && data.error) || "Falha ao testar"}`, "error", "TRES_TEST_FAILED");
  } catch { logTresUi("test.network_failed", "[3 Dicas] Falha de rede ao enviar teste visual.", "error", "TRES_TEST_NETWORK_FAILED"); }
}

async function saveTresConfig() { return tresSaver.flush(); }

// Boot dos estados do Caça Palavras após carregar as funções do módulo.
loadCacaState();
loadCacaConfig();
