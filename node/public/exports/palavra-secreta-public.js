/* JavaScript exportado da página pública Palavra Secreta. Blocos mantidos na ordem original. */


function reportWebGameError(event, message, error) {
  const record = { category: "error", level: "error", event, source: "browser", message,
    details: { error_type: (error && error.name) || "ClientError" } };
  try { console.error(record); } catch (e) {}
}

const q = new URLSearchParams(location.search);
const token = q.get("tk") || localStorage.getItem("token");
if (!token) location.href = "/login";
const room = new URLSearchParams(location.search).get("room") || "";
let state = { secretLength: 0, guesses: [], hintCount: 0, finished: false, secretWord: "", currentGameId: null, postGameSummary: null, ttsSettings: {}, sizeRevealed: false, sizeGift: "", letterGift: "", firstLetterRevealed: false, firstLetter: "", letterHintDismissed: false, tapMetaCurrent: 0, tapMetaTotal: 0, tapMetaReady: false, sizeRevealAnim: false, display: { riddleVisible: false, rankingView: "live" } };
let ws = null;

function authFetch(path, opts = {}) {
  const headers = { ...(opts.headers || {}), Authorization: "Bearer " + token };
  return fetch(path, { ...opts, headers });
}
function esc(s) { return String(s ?? "").replace(/[&<>"']/g, c => ({ "&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;" }[c])); }

function connectWS() {
  const proto = location.protocol === "https:" ? "wss" : "ws";
  ws = new WebSocket(`${proto}://${location.host}/browser?token=${encodeURIComponent(token)}`);

  ws.onopen = () => {
    document.getElementById("statusBadge").textContent = "🟢 Conectado";
    document.getElementById("statusBadge").style.color = "#4aff4a";
    loadGameState();
  };

  ws.onclose = () => {
    document.getElementById("statusBadge").textContent = "🔴 Desconectado";
    document.getElementById("statusBadge").style.color = "#ff4444";
    setTimeout(connectWS, 3000);
  };

  ws.onmessage = (e) => {
    const msg = JSON.parse(e.data);
    handleMessage(msg);
  };
}

connectWS();

let riddleHideTimeout = null;
let shakeInterval = null;

function handleMessage(msg) {
  switch (msg.type) {
    case "python_connected":
      document.getElementById("statusBadge").textContent = "🟢 Live Conectada";
      loadGameState();
      break;

    case "python_disconnected":
      document.getElementById("statusBadge").textContent = "🟡 Live Desconectada";
      break;

    case "game_start":
      applyGameStart(msg);
      hideStartBar();
      hideWaitingScreen();
      break;

    case "game_preparing":
      document.getElementById("statusBadge").textContent = "⏳ Preparando próxima partida…";
      document.getElementById("statusBadge").style.color = "#ffb84d";
      break;

    case "gift_config_updated":
      // We only care about active_gift changes, which come in other events.
      break;

    case "guess":
      if (msg.tension_score !== undefined) {
        state.tensionScore = msg.tension_score;
        state.isFinalBoss = !!msg.is_final_boss;
        updateTensionBar(state.tensionScore, state.isFinalBoss);
      }
      if (msg.active_gift) {
        renderActiveGift(msg.active_gift);
      }
      handleGuessHighlight(msg);
      break;

    case "guess_duplicate":
      handleGuessHighlight({ ...msg, is_duplicate: true });
      break;

    case "roulette_drop":
      if (msg.tension_score !== undefined) {
        state.tensionScore = msg.tension_score;
        state.isFinalBoss = !!msg.is_final_boss;
        updateTensionBar(state.tensionScore, state.isFinalBoss);
      }
      handleRouletteDrop(msg);
      break;

    case "likes_ranking":
      if (msg.tap_meta_total) {
        state.tapMetaCurrent = msg.tap_meta_current || 0;
        state.tapMetaTotal = msg.tap_meta_total;
        state.tapMetaReady = !!msg.tap_meta_ready;
        renderTapBar();
      }
      break;

    case "tap_meta_reached":
      onTapMetaReached(msg);
      break;

    case "gift_hint":
      // Replaced by roulette_drop hint, keeping as fallback
      if (msg.hint_word) {
        state.hintCount++;
        document.getElementById("hintCount").textContent = state.hintCount;
        showNotification(`💡 Dica: ${msg.hint_word}`, "#cc88ff");
        showDicaOverlay(msg.gift, msg.nickname || msg.user, msg.hint_word);
      }
      break;

    case "size_revealed":
      state.sizeRevealed = true;
      if (msg.secret_length) state.secretLength = msg.secret_length;
      state.sizeRevealAnim = true;
      renderBoxes();
      startLetterGiftPromptCycle();
      renderActiveGift(state.activeGift);
      if (msg.nickname || msg.user) {
        showNotification(`? @${msg.nickname || msg.user} revelou o tamanho! (${msg.secret_length} letras)`, "#a78bfa");
      }
      break;

    case "letter_revealed":
      state.firstLetterRevealed = true;
      if (msg.first_letter) state.firstLetter = msg.first_letter;
      if (msg.secret_length) state.secretLength = msg.secret_length;
      renderBoxes();
      stopLetterGiftPromptCycle();
      renderActiveGift(state.activeGift);
      if (msg.nickname || msg.user) {
        showNotification(`🔤 @${msg.nickname || msg.user} revelou a 1ª letra!`, "#a78bfa");
      }
      break;

    case "riddle_started":
      handleRiddleStarted(msg);
      break;

    case "riddle_ready":
      handleRiddleReady(msg);
      break;

    case "display_action":
      handleDisplayAction(msg);
      break;

    case "game_over":
      applyGameOver(msg);
      break;
  }
}

function applyGameStart(msg) {
  stopSidebarGiftPromptCycle();
  resetRiddleCard();
  guessHighlightQueue = [];
  guessHighlightShowing = false;
  hideWaitingScreen();
  document.getElementById("guessIncomingSlot").replaceChildren();
  document.getElementById("guessIncomingSlot").style.display = "";
  rouletteQueue = [];
  rouletteShowing = false;
  dicaQueue = [];
  dicaShowing = false;

  state.secretLength = msg.secret_length;
  state.currentGameId = msg.game_id;
  state.hintCount = 0;
  state.guesses = [];
  state.finished = false;
  state.secretWord = "";
  state.postGameSummary = null;
  state.riddleGifts = msg.riddle_gifts || [];
  state.hintGifts = msg.hint_gifts || [];
  state.sizeGift = msg.size_gift || "";
  state.sizeRevealed = !!msg.size_revealed;
  state.sizeRevealAnim = false;
  state.letterGift = msg.letter_gift || "";
  state.firstLetterRevealed = !!msg.first_letter_revealed;
  state.firstLetter = msg.first_letter || "";
  state.letterHintDismissed = false;
  state.display.riddleVisible = false;
  state.currentRiddleStage = 0;

  document.getElementById("gameOverBanner").style.display = "none";
  closePostGameModal();
  enablePostGame();
  document.getElementById("guessCount").textContent = "0";
  document.getElementById("hintCount").textContent = "0";
  document.getElementById("gameIdLabel").textContent = `#${msg.game_id}`;

  state.activeGift = msg.active_gift || null;
  state.tensionScore = msg.tension_score || 0;
  state.isFinalBoss = !!msg.is_final_boss;
  state.tapMetaCurrent = 0;
  state.tapMetaTotal = msg.tap_meta_total || 1000;
  state.tapMetaReady = false;

  updateTensionBar(state.tensionScore, state.isFinalBoss);
  renderActiveGift(state.activeGift);
  renderTapBar();
  startShakeInterval();
  renderBoxes();
  renderGuesses();
  refreshRanking();
  stopLetterGiftPromptCycle();
  wordAreaMode = "word";
  startLetterGiftPromptCycle();
}

const GIFT_PT_MAP = {
  "rose": "Rosa",
  "finger heart": "Coração com Dedos",
  "hand heart": "Coração com as Mãos",
  "tiktok": "TikTok",
  "ice cream": "Sorvete",
  "doughnut": "Rosquinha",
  "donut": "Rosquinha",
  "coffee": "Café",
  "weights": "Halteres",
  "paper crane": "Tsuru",
  "cap": "Boné",
  "panda": "Panda",
  "perfume": "Perfume",
  "microphone": "Microfone",
  "crown": "Coroa",
  "gg": "GG",
  "love bear": "Ursinho",
  "sunglasses": "Óculos de Sol",
  "gold mine": "Mina de Ouro",
  "lion": "Leão",
  "galaxy": "Galáxia",
  "universe": "Universo",
  "rosa": "Rosa"
};

let giftCatalog = [];
let giftCatalogById = new Map();
let giftCatalogByName = new Map();
let giftCatalogPromise = null;

function normalizeGiftLookupKey(value) {
  return String(value || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim().toLocaleLowerCase("pt-BR");
}

function buildGiftCatalogIndexes(items) {
  giftCatalog = Array.isArray(items) ? items : [];
  giftCatalogById = new Map();
  giftCatalogByName = new Map();
  for (const item of giftCatalog) {
    if (!item || typeof item !== "object") continue;
    const id = item.id ?? item.gift_id ?? item.gid;
    if (id != null && String(id).trim()) giftCatalogById.set(String(id).trim(), item);
    for (const name of [item.name_pt, item.name, item.name_en, item.gift_name, item.label]) {
      const key = normalizeGiftLookupKey(name);
      if (key) giftCatalogByName.set(key, item);
    }
  }
}

function getGiftCatalogItem(giftRef) {
  if (giftRef == null) return null;
  if (typeof giftRef === "object") {
    const id = giftRef.id ?? giftRef.gift_id ?? giftRef.gid;
    if (id != null && giftCatalogById.has(String(id).trim())) return giftCatalogById.get(String(id).trim());
    for (const key of [giftRef.name_pt, giftRef.name, giftRef.name_en, giftRef.gift_name, giftRef.label]) {
      const item = giftCatalogByName.get(normalizeGiftLookupKey(key));
      if (item) return item;
    }
    return null;
  }
  const value = String(giftRef).trim();
  if (!value || /^(?:undefined|null|\[object object\])$/i.test(value) || /^\d+$/.test(value) || /^(?:https?:\/\/|\/|[\w.-]+\.(?:png|jpe?g|webp|gif)(?:\?|$))/i.test(value)) {
    return giftCatalogById.get(value) || null;
  }
  return giftCatalogByName.get(normalizeGiftLookupKey(value)) || null;
}

function getGiftPtName(giftRef) {
  if (giftRef == null) return "";
  const item = getGiftCatalogItem(giftRef);
  const candidates = [
    item && item.name_pt, item && item.name, item && item.name_en, item && item.gift_name, item && item.label,
    typeof giftRef === "object" ? giftRef.name_pt : giftRef,
    typeof giftRef === "object" ? giftRef.name : "",
    typeof giftRef === "object" ? giftRef.name_en : "",
    typeof giftRef === "object" ? giftRef.gift_name : "",
    typeof giftRef === "object" ? giftRef.label : "",
  ];
  for (const candidate of candidates) {
    if (typeof candidate !== "string") continue;
    const value = candidate.trim();
    if (!value || /^(?:undefined|null|\[object object\])$/i.test(value) || /^\d+$/.test(value) || /^(?:https?:\/\/|\/|[\w.-]+\.(?:png|jpe?g|webp|gif)(?:\?|$))/i.test(value)) continue;
    return GIFT_PT_MAP[normalizeGiftLookupKey(value)] || value;
  }
  return "";
}

function getGiftDiamonds(giftRef) {
  const item = getGiftCatalogItem(giftRef);
  return item ? Math.max(1, Number(item.diamond_count) || 1) : 1;
}

function loadGiftCatalog() {
  if (giftCatalogPromise) return giftCatalogPromise;
  giftCatalogPromise = fetch("/api/gifts")
    .then((response) => response.ok ? response.json() : null)
    .then((data) => {
      if (!data || !data.success) {
        giftCatalogPromise = null;
        return giftCatalog;
      }
      buildGiftCatalogIndexes(data.gifts);
      if (state.currentGameId) {
        renderActiveGift(state.activeGift);
        renderBoxes();
      }
      return giftCatalog;
    })
    .catch(() => {
      giftCatalogPromise = null;
      return giftCatalog;
    });
  return giftCatalogPromise;
}

function renderActiveGift(giftName) {
  state.activeGift = giftName;
  const section = document.getElementById("giftsSection");
  // Card DICA/BOSS é parte da coluna de status: aparece sempre que há jogo ativo.
  if (!state.currentGameId) {
    if (section) section.style.display = "none";
    return;
  }
  if (section) section.style.display = "block";
  syncSidebarGiftPrompt();
}

let sidebarGiftPromptTimer = null;
let sidebarGiftPromptSlide = "hint";
let sidebarGiftPromptAnimationToken = 0;

function sidebarLetterGiftEligible() {
  return !!state.currentGameId && state.sizeRevealed && !!state.letterGift && !state.firstLetterRevealed && !state.finished;
}

function stopSidebarGiftPromptCycle() {
  if (sidebarGiftPromptTimer) {
    clearTimeout(sidebarGiftPromptTimer);
    sidebarGiftPromptTimer = null;
  }
  sidebarGiftPromptSlide = "hint";
  sidebarGiftPromptAnimationToken++;
}

function scheduleSidebarGiftPromptCycle() {
  if (sidebarGiftPromptTimer || !sidebarLetterGiftEligible()) return;
  const delay = 4200 + Math.random() * 3000;
  sidebarGiftPromptTimer = setTimeout(() => {
    sidebarGiftPromptTimer = null;
    if (!sidebarLetterGiftEligible()) {
      sidebarGiftPromptSlide = "hint";
      renderSidebarGiftPrompt("hint");
      return;
    }
    if (rouletteShowing || state.display.riddleVisible) {
      scheduleSidebarGiftPromptCycle();
      return;
    }
    sidebarGiftPromptSlide = sidebarGiftPromptSlide === "hint" ? "letter" : "hint";
    renderSidebarGiftPrompt(sidebarGiftPromptSlide, true);
    scheduleSidebarGiftPromptCycle();
  }, delay);
}

function syncSidebarGiftPrompt() {
  if (!sidebarLetterGiftEligible()) {
    stopSidebarGiftPromptCycle();
  } else {
    scheduleSidebarGiftPromptCycle();
  }
  if (rouletteShowing || state.display.riddleVisible) return;
  renderSidebarGiftPrompt(sidebarGiftPromptSlide);
}

function renderSidebarGiftPrompt(slide, animate = false) {
  const titleEl = document.getElementById("rouletteTitle");
  const subEl = document.getElementById("rouletteSub");
  const detailEl = document.getElementById("rouletteDetail");
  const card = document.getElementById("rouletteCard");
  const line = document.querySelector("#rouletteStandardView .roulette-line");

  const isLetter = slide === "letter" && sidebarLetterGiftEligible();
  const isBoss = !isLetter && state.isFinalBoss && !state.finished;
  const animationToken = ++sidebarGiftPromptAnimationToken;

  if (line) {
    line.classList.remove("gift-prompt-enter");
    if (animate) void line.offsetWidth;
  }
  const giftRef = isLetter ? state.letterGift : state.activeGift;
  const giftName = getGiftPtName(giftRef);
  if (detailEl) detailEl.style.display = "none";

  if (isBoss) {
    if (card) card.classList.add("boss-mode");
    if (titleEl) {
      titleEl.textContent = "BOSS FINAL";
      titleEl.style.color = "#fbbf24";
      titleEl.style.textShadow = "0 0 10px rgba(251, 191, 36, 0.8)";
    }
    if (subEl) {
      subEl.textContent = giftName || "Etapa decisiva da partida";
    }
    if (card) {
      card.style.borderColor = "#fbbf24";
      card.style.boxShadow = "0 0 25px rgba(251, 191, 36, 0.4), inset 0 0 15px rgba(251, 191, 36, 0.15)";
    }
  } else {
    if (card) card.classList.remove("boss-mode");
    if (titleEl) {
      titleEl.textContent = isLetter ? "REVELAR A PRIMEIRA LETRA" : "DICA";
      titleEl.style.color = "#cc88ff";
      titleEl.style.textShadow = "0 0 8px rgba(167, 139, 250, 0.6)";
    }
    if (subEl) {
      subEl.textContent = giftName || (isLetter ? "Primeira letra ainda não revelada" : "Acompanhe o progresso da rodada");
    }
    if (card) {
      card.style.borderColor = "rgba(167, 139, 250, 0.4)";
      card.style.boxShadow = "0 0 20px rgba(167, 139, 250, 0.15), inset 0 0 12px rgba(167, 139, 250, 0.08)";
    }
  }

  if (animate && line) {
    requestAnimationFrame(() => {
      if (animationToken === sidebarGiftPromptAnimationToken) line.classList.add("gift-prompt-enter");
    });
  }
}

function lerpColor(c1, c2, t) {
  const p = (h) => parseInt(h.slice(1), 16);
  const r1 = (p(c1) >> 16) & 255, g1 = (p(c1) >> 8) & 255, b1 = p(c1) & 255;
  const r2 = (p(c2) >> 16) & 255, g2 = (p(c2) >> 8) & 255, b2 = p(c2) & 255;
  const r = Math.round(r1 + (r2 - r1) * t);
  const g = Math.round(g1 + (g2 - g1) * t);
  const b = Math.round(b1 + (b2 - b1) * t);
  return `rgb(${r}, ${g}, ${b})`;
}

function tensionColor(score) {
  const stops = [
    [0, "#3b82f6"],
    [33, "#06b6d4"],
    [50, "#fbbf24"],
    [75, "#f97316"],
    [100, "#ef4444"],
  ];
  for (let i = 0; i < stops.length - 1; i++) {
    const [s1, c1] = stops[i];
    const [s2, c2] = stops[i + 1];
    if (score <= s2) {
      const t = Math.max(0, Math.min(1, (score - s1) / (s2 - s1)));
      return lerpColor(c1, c2, t);
    }
  }
  return stops[stops.length - 1][1];
}

function triggerTensionCharge() {
  const fill = document.getElementById("tensionBarFill");
  if (!fill) return;
  fill.classList.remove("tension-charge");
  void fill.offsetWidth; // reflow para reiniciar a animação
  fill.classList.add("tension-charge");
}

function updateTensionBar(score, isFinalBoss) {
  const metaCard = document.querySelector(".tension-meta");
  const fill = document.getElementById("tensionBarFill");
  const icon = document.getElementById("tensionBarIcon");

  if (!metaCard || !fill || !icon) return;

  metaCard.style.display = state.currentGameId ? "block" : "none";

  // Clamp score
  score = Math.max(0, Math.min(100, score));
  fill.style.width = `${score}%`;

  // Cor contínua: do início (azul) até a ponta no nível atual
  const edge = isFinalBoss ? "#ef4444" : tensionColor(score);
  fill.style.background = `linear-gradient(90deg, #3b82f6 0%, ${edge} 100%)`;
  fill.style.boxShadow = `0 0 10px -2px ${edge}`;

  // Icons
  icon.classList.remove("tension-pulse");
  if (isFinalBoss || score >= 80) {
    icon.textContent = "🌋";
    icon.classList.add("tension-pulse");
  } else if (score >= 40) {
    icon.textContent = "🔥";
  } else {
    icon.textContent = "❄️";
  }

  // Pulso de "carga" a cada atualização (do início até o ponto atual)
  triggerTensionCharge();
}

function startShakeInterval() {
  if (shakeInterval) clearInterval(shakeInterval);
  shakeInterval = setInterval(() => {
    const card = document.getElementById("rouletteCard");
    if (card) {
      card.classList.add("roulette-vibrating");
      setTimeout(() => card.classList.remove("roulette-vibrating"), 700);
    }
  }, 15000);
}

let rouletteQueue = [];
let rouletteShowing = false;

function handleRouletteDrop(msg) {
  rouletteQueue.push(msg);
  processRouletteQueue();
}

function showCardHintWord(word) {
  const std = document.getElementById("rouletteStandardView");
  const rev = document.getElementById("rouletteRevealView");
  const titleEl = document.getElementById("rouletteTitle");
  const subEl = document.getElementById("rouletteSub");
  const detailEl = document.getElementById("rouletteDetail");

  if (std) std.style.display = "block";
  if (rev) rev.style.display = "none";
  if (titleEl) {
    titleEl.textContent = state.isFinalBoss ? "BOSS FINAL" : "DICA REVELADA";
    titleEl.style.color = state.isFinalBoss ? "#fbbf24" : "#a78bfa";
    titleEl.style.textShadow = state.isFinalBoss
      ? "0 0 10px rgba(251, 191, 36, 0.8)"
      : "0 0 8px rgba(167,139,250,0.6)";
  }
  if (subEl) {
    subEl.textContent = getGiftPtName(state.activeGift) || "Dica revelada nesta rodada";
  }
  if (detailEl) {
    const clue = String(word || "").trim();
    detailEl.textContent = clue ? `Última dica: ${clue}` : "";
    detailEl.style.display = clue ? "block" : "none";
  }
}

function showCardRiddle() {
  const std = document.getElementById("rouletteStandardView");
  const rev = document.getElementById("rouletteRevealView");
  const titleEl = document.getElementById("rouletteTitle");
  const subEl = document.getElementById("rouletteSub");
  const detailEl = document.getElementById("rouletteDetail");

  if (std) std.style.display = "block";
  if (rev) rev.style.display = "none";
  if (titleEl) {
    titleEl.textContent = "CHARADA";
    titleEl.style.color = "#FBBF24";
    titleEl.style.textShadow = "0 0 10px rgba(251, 191, 36, 0.7)";
  }
  if (subEl) {
    subEl.textContent = getGiftPtName(state.activeGift) || "Gerando charada...";
  }
  if (detailEl) detailEl.style.display = "none";
}

function resetRouletteView() {
  const std = document.getElementById("rouletteStandardView");
  const rev = document.getElementById("rouletteRevealView");
  const card = document.getElementById("rouletteCard");

  if (std) std.style.display = "flex";
  if (rev) rev.style.display = "none";
  if (card) card.classList.remove("roulette-pulsing");

  renderActiveGift(state.activeGift);
}

function processRouletteQueue() {
  if (rouletteShowing || rouletteQueue.length === 0) return;
  rouletteShowing = true;

  const current = rouletteQueue.shift();
  const card = document.getElementById("rouletteCard");

  if (document.hidden) {
    let cur = current;
    while (true) {
      if (cur.reward_type === "hint") {
        state.hintCount++;
        document.getElementById("hintCount").textContent = state.hintCount;
        addGuessToList({
          word: cur.hint_word,
          rank: cur.hint_rank,
          user: cur.user,
          nickname: cur.nickname,
          avatar: cur.avatar,
          color: cur.color,
          is_hint: true,
          gift: cur.gift,
        });
        if (cur.active_gift) renderActiveGift(cur.active_gift);
      } else if (cur.reward_type === "riddle_started") {
        handleRiddleStarted(cur);
      } else if (cur.reward_type === "riddle_ready") {
        handleRiddleReady(cur);
      }
      if (rouletteQueue.length === 0) break;
      cur = rouletteQueue.shift();
    }
    rouletteShowing = false;
    return;
  }

  // Rule of queue acceleration: If more than 4 items are pending, use a fast spin (500ms)
  const isFast = rouletteQueue.length > 4;
  const spinTime = isFast ? 500 : 2000;

  // Dica não gira/agita o card: apenas troca o texto e restaura depois.
  const isHint = current.reward_type === "hint";
  if (card && !isHint) {
    card.classList.add(isFast ? "roulette-vibrating" : "roulette-spinning");
  }

  setTimeout(() => {
    if (card) {
      card.classList.remove("roulette-spinning");
      card.classList.remove("roulette-vibrating");
    }

    // Process the reward based on type
    if (current.reward_type === "hint") {
      state.hintCount++;
      document.getElementById("hintCount").textContent = state.hintCount;

      // Card DICA/BOSS: exibe a palavra revelada no lugar de "DICA"
      showCardHintWord(current.hint_word);

      showDicaOverlay(current.gift, current.nickname || current.user, current.hint_word);
      addGuessToList({
        word: current.hint_word,
        rank: current.hint_rank,
        user: current.user,
        nickname: current.nickname,
        avatar: current.avatar,
        color: current.color,
        is_hint: true,
        gift: current.gift,
      });

      setTimeout(() => {
        resetRouletteView();
        if (current.active_gift) {
          renderActiveGift(current.active_gift);
        }
        rouletteShowing = false;
        setTimeout(processRouletteQueue, 400);
      }, 5500);

    } else if (current.reward_type === "riddle_started") {
      showCardRiddle();
      handleRiddleStarted(current);

      setTimeout(() => {
        resetRouletteView();
        if (current.active_gift) {
          renderActiveGift(current.active_gift);
        }
        rouletteShowing = false;
        setTimeout(processRouletteQueue, 200);
      }, 4000);

    } else if (current.reward_type === "riddle_ready") {
      showCardRiddle();
      handleRiddleReady(current);

      setTimeout(() => {
        resetRouletteView();
        if (current.active_gift) {
          renderActiveGift(current.active_gift);
        }
        rouletteShowing = false;
        setTimeout(processRouletteQueue, 200);
      }, 4000);
    }
  }, spinTime);
}

function handleRiddleStarted(msg) {
  if (riddleHideTimeout) { clearTimeout(riddleHideTimeout); riddleHideTimeout = null; }
  state.display.riddleVisible = true;
  state.currentRiddleStage = msg.stage || state.currentRiddleStage;
  const panel = document.getElementById("riddlePanel");
  if (!panel) return;
  panel.classList.remove("riddle-hiding");
  panel.style.display = "block";
  document.getElementById("riddleLoading").style.display = "flex";
  document.getElementById("riddleBody").style.display = "none";
}

function handleRiddleReady(msg) {
  if (riddleHideTimeout) { clearTimeout(riddleHideTimeout); riddleHideTimeout = null; }
  state.currentRiddleStage = msg.stage;
  state.display.riddleVisible = true;
  stopLetterGiftPromptCycle();

  document.getElementById("riddleLoading").style.display = "none";
  document.getElementById("riddleBody").style.display = "block";

  // Typewriter effect
  typewriterText("riddleText", msg.text, 30);
}

function closeRiddleCard() {
  if (typewriterInterval) {
    clearInterval(typewriterInterval);
    typewriterInterval = null;
  }
  state.display.riddleVisible = false;
  const rp = document.getElementById("riddlePanel");
  if (rp) {
    if (riddleHideTimeout) clearTimeout(riddleHideTimeout);
    rp.classList.add("riddle-hiding");
    riddleHideTimeout = setTimeout(() => {
      rp.style.display = "none";
      rp.classList.remove("riddle-hiding");
      riddleHideTimeout = null;
    }, 220);
  }
  applyRankingVisibility();
  renderActiveGift(state.activeGift);
  startLetterGiftPromptCycle();
}

function resetRiddleCard() {
  if (typewriterInterval) {
    clearInterval(typewriterInterval);
    typewriterInterval = null;
  }
  if (riddleHideTimeout) {
    clearTimeout(riddleHideTimeout);
    riddleHideTimeout = null;
  }
  state.currentRiddleStage = 0;
  state.display.riddleVisible = false;
  const panel = document.getElementById("riddlePanel");
  if (panel) {
    panel.classList.remove("riddle-hiding");
    panel.style.display = "none";
  }
  const loading = document.getElementById("riddleLoading");
  if (loading) loading.style.display = "flex";
  const body = document.getElementById("riddleBody");
  if (body) body.style.display = "none";
  const text = document.getElementById("riddleText");
  if (text) text.textContent = "";
}

function handleDisplayAction(msg) {
  if (!msg || !msg.action) return;
  if (msg.action === "close_riddle") {
    closeRiddleCard();
  } else if (msg.action === "change_ranking") {
    if (msg.ranking_view) setRankingMode(msg.ranking_view);
  } else if (msg.action === "show_postgame") {
    openPostGameModal();
  } else if (msg.action === "close_postgame") {
    closePostGameModal();
  }
}

let typewriterInterval = null;

function typewriterText(elementId, text, speed) {
  const el = document.getElementById(elementId);
  if (!el) return;
  if (typewriterInterval) clearInterval(typewriterInterval);
  el.textContent = "";
  let i = 0;
  typewriterInterval = setInterval(() => {
    if (i < text.length) {
      el.textContent += text.charAt(i);
      i++;
    } else {
      clearInterval(typewriterInterval);
      typewriterInterval = null;
    }
  }, speed);
}

function fitSecretLetterGrid(container) {
  if (!container || !container.classList.contains("secret-letter-grid")) return;
  const slots = Array.from(container.querySelectorAll(":scope > .letter-slot"));
  const width = container.clientWidth;
  if (!slots.length || !width) return;

  const style = getComputedStyle(container);
  const maxBox = parseFloat(style.getPropertyValue("--secret-box-max"));
  const maxFont = parseFloat(style.getPropertyValue("--secret-letter-font-max"));
  const maxGap = parseFloat(style.getPropertyValue("--secret-letter-gap"));
  // Keep the original size until the complete centered row exceeds the frame.
  // Reduce spacing only when keeping it would consume more than half a cell.
  const gap = Math.min(maxGap, width / (slots.length * 3));
  const cellWidth = Math.min(maxBox, (width - gap * (slots.length - 1)) / slots.length);
  const scale = cellWidth / maxBox;
  container.style.setProperty("--secret-box-width", `${cellWidth}px`);
  container.style.setProperty("--secret-box-font-size", `${maxFont * scale}px`);
  container.style.setProperty("--secret-box-gap", `${gap}px`);
  container.style.setProperty("--secret-number-scale", scale);
}

let secretBoxesResizeObserver = null;
function observeSecretBoxes(container) {
  if (!container || secretBoxesResizeObserver) return;
  if (typeof ResizeObserver !== "undefined") {
    secretBoxesResizeObserver = new ResizeObserver(() => fitSecretLetterGrid(container));
    secretBoxesResizeObserver.observe(container);
  } else {
    window.addEventListener("resize", () => fitSecretLetterGrid(container));
  }
}

function renderBoxes() {
  const container = document.getElementById("secretBoxes");
  if (!container) return;
  container.classList.remove("secret-letter-grid");
  container.style.removeProperty("--secret-box-width");
  container.style.removeProperty("--secret-box-gap");
  container.style.removeProperty("--secret-number-scale");
  container.style.removeProperty("--secret-box-font-size");
  if (wordAreaMode === "letter_gift_prompt" && letterPromptEligible()) {
    renderGiftPromptCard(state.letterGift, "REVELAR A PRIMEIRA LETRA");
    return;
  }
  container.innerHTML = "";
  // Tamanho oculto: informa que a palavra ainda não foi revelada por completo.
  const locked = state.sizeGift && !state.sizeRevealed && !state.finished;
  if (locked) {
    renderGiftPromptCard(state.sizeGift, "REVELAR O TAMANHO DA PALAVRA");
    return;
  }
  const n = state.secretLength;
  container.classList.add("secret-letter-grid");
  // Animação sequencial ao revelar o tamanho (cada letra sobe da esquerda p/ direita)
  const animate = !!state.sizeRevealAnim;
  state.sizeRevealAnim = false;
  for (let i = 0; i < n; i++) {
    const slot = document.createElement("div");
    slot.className = "letter-slot";
    if (animate) slot.style.animationDelay = (i * 90) + "ms";
    const box = document.createElement("div");
    box.className = "box";
    if (state.finished) {
      box.textContent = state.secretWord[i] || "?";
      box.classList.add("revealed");
    } else if (state.firstLetterRevealed && i === 0 && state.firstLetter) {
      box.textContent = state.firstLetter;
      box.classList.add("revealed");
    }
    const num = document.createElement("div");
    num.className = "letter-number";
    num.textContent = i + 1;
    slot.appendChild(box);
    slot.appendChild(num);
    container.appendChild(slot);
  }
  observeSecretBoxes(container);
  fitSecretLetterGrid(container);
}

function renderGiftPromptCard(giftRef, title) {
  const container = document.getElementById("secretBoxes");
  if (!container) return;
  container.innerHTML = "";
  const wrap = document.createElement("div");
  wrap.className = "size-lock";
  const heading = document.createElement("span");
  heading.className = "size-lock-title";
  heading.textContent = title;
  wrap.appendChild(heading);
  const giftName = getGiftPtName(giftRef);
  if (giftName) {
    const name = document.createElement("span");
    name.className = "size-lock-name";
    name.textContent = giftName;
    wrap.appendChild(name);
  }
  container.appendChild(wrap);
}

let wordAreaMode = "word";
let letterPromptTimer = null;
let letterPromptHideTimer = null;

function letterPromptEligible() {
  return !!state.currentGameId && (!!state.sizeRevealed || !state.sizeGift) && !!state.letterGift && !state.firstLetterRevealed && !state.finished;
}

function startLetterGiftPromptCycle() {
  stopLetterGiftPromptCycle();
  if (!letterPromptEligible()) { wordAreaMode = "word"; renderBoxes(); return; }
  wordAreaMode = "word";
  letterPromptTimer = setTimeout(showLetterGiftPrompt, 30000);
}

function stopLetterGiftPromptCycle() {
  if (letterPromptTimer) { clearTimeout(letterPromptTimer); letterPromptTimer = null; }
  if (letterPromptHideTimer) { clearTimeout(letterPromptHideTimer); letterPromptHideTimer = null; }
  if (wordAreaMode !== "word") { wordAreaMode = "word"; renderBoxes(); }
}

function showLetterGiftPrompt() {
  letterPromptTimer = null;
  if (!letterPromptEligible() || state.display.riddleVisible) {
    letterPromptTimer = setTimeout(showLetterGiftPrompt, 30000);
    return;
  }
  wordAreaMode = "letter_gift_prompt";
  renderBoxes();
  letterPromptHideTimer = setTimeout(hideLetterGiftPrompt, 3000);
}

function hideLetterGiftPrompt() {
  letterPromptHideTimer = null;
  wordAreaMode = "word";
  renderBoxes();
  if (letterPromptEligible() && !state.display.riddleVisible) {
    letterPromptTimer = setTimeout(showLetterGiftPrompt, 30000);
  }
}

function renderTapBar() {
  const fill = document.getElementById("tapBarFill");
  if (!fill) return;
  const total = state.tapMetaTotal || 0;
  const cur = Math.max(0, Math.min(total, state.tapMetaCurrent || 0));
  const pct = total > 0 ? (cur / total) * 100 : 0;
  const full = !!state.tapMetaReady || pct >= 100;
  fill.style.width = (full ? 100 : pct) + "%";
  fill.classList.toggle("full", full);
  fill.classList.toggle("tap-meta-boss-ready", !!state.tapMetaReady);

  const metaCard = document.getElementById("tapMetaCard");
  if (metaCard) metaCard.style.display = state.currentGameId ? "block" : "none";

  const label = document.getElementById("tapMetaLabel");
  if (label) label.hidden = !!state.tapMetaReady;

  const values = document.getElementById("tapMetaValues");
  if (values && state.tapMetaReady) {
    values.textContent = "BOSS ATIVO";
  } else if (values && total > 0) {
    values.textContent = `${Math.round(cur)} / ${Math.round(total)}`;
  } else if (values) {
    values.textContent = "";
  }
}

function onTapMetaReached(msg) {
  const heart = document.getElementById("tapHeart");
  if (msg.blocked) {
    if (heart) {
      heart.classList.remove("explode");
      heart.classList.add("explode");
      setTimeout(() => heart.classList.remove("explode"), 800);
    }
    showNotification("🔒 Meta de Tap atingida! Final Boss ativo — dica aguardando...", "#f87171");
    return;
  }
  state.tapMetaCurrent = 0;
  state.tapMetaReady = false;
  if (heart) {
    heart.classList.remove("explode");
    heart.classList.add("explode");
    setTimeout(() => heart.classList.remove("explode"), 800);
  }
  renderTapBar();
  showNotification("💡 Meta de Tap atingida! Dica/Charada liberada!", "#fbbf24");
}

let guessHighlightQueue = [];
let guessHighlightShowing = false;

function renderGameOver(winner, html) {
  stopSidebarGiftPromptCycle();
  if (!rouletteShowing && !state.display.riddleVisible) renderSidebarGiftPrompt("hint");
  const incomingSlot = document.getElementById("guessIncomingSlot");
  if (incomingSlot) { incomingSlot.replaceChildren(); incomingSlot.style.display = "none"; }
  const banner = document.getElementById("gameOverBanner");
  const name = document.getElementById("winnerName");
  if (banner) {
    banner.classList.remove("no-winner", "has-winner");
    banner.classList.add(winner === "Ninguém" ? "no-winner" : "has-winner");
    banner.style.display = "block";
  }
  if (name) name.innerHTML = html;
}

function applyGameOver(msg) {
  guessHighlightQueue = [];
  guessHighlightShowing = false;
  if (Array.isArray(msg.guesses)) state.guesses = msg.guesses;
  state.finished = true;
  state.secretWord = msg.secret_word;
  state.secretLength = (msg.secret_word || "").length;
  state.postGameSummary = msg.post_game_summary || null;
  document.getElementById("guessCount").textContent = state.guesses.length;

  if (msg.winner === "Ninguém") {
    renderGameOver("Ninguém", `<span class="end-icon">✖</span> Partida encerrada sem vencedor`);
  } else {
    renderGameOver(msg.winner, `<img src="${msg.avatar || ''}" class="winner-av" onerror="this.style.display='none'"><span>🏆 ${msg.nickname || msg.winner}</span><div class="winner-msg">Acertou a Palavra Secreta!</div>`);
  }
  renderBoxes();
  renderGuesses(true);
  refreshRanking();
  showStartBar("Jogo finalizado! Aguardando a próxima partida...");
  hideWaitingScreen();
  enablePostGame();
  state.display.riddleVisible = false;
  stopLetterGiftPromptCycle();
}

const GUESS_TOP_MS = 1200;  // tempo para ler o palpite no topo
const GUESS_GAP_MS = 20;    // intervalo antes do proximo

function handleGuessHighlight(msg) {
  if (!msg || !msg.word || state.finished) return;

  const alreadyListed = state.guesses.some(g => g.word.toLowerCase() === msg.word.toLowerCase());
  const isDuplicate = !!msg.is_duplicate || alreadyListed;
  if (!isDuplicate) addGuessToList(msg);

  // O acerto já aparece no ranking; game_over apresenta o vencedor.
  if (Number(msg.rank) === 1) return;

  // A lista é imediata; sob carga, apenas o destaque visual é condensado.
  guessHighlightQueue = guessHighlightQueue.filter(item => item.is_game_over_event);
  guessHighlightQueue.push({ ...msg, is_duplicate: isDuplicate, alreadyListed: true });
  processGuessHighlightQueue();
}

function processGuessHighlightQueue() {
  if (state.finished) {
    guessHighlightQueue = [];
    guessHighlightShowing = false;
    return;
  }
  if (guessHighlightShowing || guessHighlightQueue.length === 0) return;
  guessHighlightShowing = true;

  const current = guessHighlightQueue.shift();
  const isDuplicate = current.is_duplicate || (!current.alreadyListed && state.guesses.some(g => g.word.toLowerCase() === (current.word || "").toLowerCase()));

  if (current.is_game_over_event) {
    applyGameOver(current.msg);
    return;
  }

  if (document.hidden) {
    if (!isDuplicate) addGuessToList(current);
    guessHighlightShowing = false;
    processGuessHighlightQueue();
    return;
  }

  // Render new guess at top (Position 1) in highlighted state
  const previous = isDuplicate ? state.guesses.find(g => g.word.toLowerCase() === (current.word || "").toLowerCase()) : null;
  const tempRow = renderNewGuessAtTop({ ...previous, ...current, rank: current.rank ?? previous?.rank, color: current.color || previous?.color, is_duplicate: isDuplicate });
  if (!tempRow) {
    addGuessToList(current);
    guessHighlightShowing = false;
    processGuessHighlightQueue();
    return;
  }

  // Hold the incoming guess briefly before moving it into its ranked position.
  setTimeout(() => {
    if (!tempRow.isConnected) return;
    if (isDuplicate) {
      highlightDuplicateRow(current.word || "");
      tempRow.remove();
    } else {
      addGuessToList(current);
      tempRow.remove();
    }

    guessHighlightShowing = false;
    setTimeout(processGuessHighlightQueue, GUESS_GAP_MS);
  }, GUESS_TOP_MS);
}

function renderNewGuessAtTop(msg) {
  const container = document.getElementById("guessIncomingSlot");
  if (!container) return null;

  const row = document.createElement("div");
  row.className = `guess-row rank-${msg.color || "red"} new-guess-highlight` + (msg.is_duplicate ? " guess-duplicate" : "");

  const rank = document.createElement("span");
  rank.className = "guess-rank";
  rank.textContent = `#${msg.rank}`;

  const word = document.createElement("span");
  word.className = "guess-word";
  word.textContent = msg.word;

  const dica = document.createElement("span");
  dica.className = "guess-dica";
  dica.textContent = "#DICA";

  const line = document.createElement("span");
  line.className = "guess-line";

  const avatar = document.createElement("img");
  avatar.className = "guess-avatar";
  avatar.src = msg.avatar || "";
  avatar.alt = "";
  avatar.onerror = function() { this.style.display = "none"; };

  const nickname = document.createElement("span");
  nickname.className = "guess-nickname";
  nickname.textContent = "@" + (msg.nickname || msg.user || "?");

  row.appendChild(rank);
  row.appendChild(word);
  if (msg.is_hint) row.appendChild(dica);
  row.appendChild(line);
  row.appendChild(avatar);
  row.appendChild(nickname);

  if (msg.is_duplicate) {
    const badge = document.createElement("span");
    badge.className = "guess-dica guess-duplicate-badge";
    badge.textContent = "REPETIDA";
    word.insertAdjacentElement("afterend", badge);
  }
  container.replaceChildren(row);
  return row;
}

function highlightDuplicateRow(word) {
  const rows = document.querySelectorAll(".guess-row");
  for (const row of rows) {
    const wordEl = row.querySelector(".guess-word");
    if (wordEl && wordEl.textContent.toLowerCase() === word.toLowerCase()) {
      row.classList.remove("duplicate-glow");
      row.offsetHeight;
      row.classList.add("duplicate-glow");
      setTimeout(() => row.classList.remove("duplicate-glow"), 3000);
      break;
    }
  }
}

function addGuessToList(msg) {
  if (!msg || !msg.word) return;
  const exists = state.guesses.some(g => g.word.toLowerCase() === msg.word.toLowerCase());
  if (exists) return;

  state.guesses.push({
    word: msg.word,
    rank: msg.rank,
    user: msg.user,
    nickname: msg.nickname || msg.user,
    avatar: msg.avatar || "",
    color: msg.color,
    is_hint: !!msg.is_hint,
    gift: msg.gift || null,
    justAdded: true
  });
  document.getElementById("guessCount").textContent = state.guesses.length;
  insertGuessRow(state.guesses[state.guesses.length - 1]);
  if (rankingMode === "guesses") renderGuessesRanking();
  renderActiveGift(state.activeGift);

  if (msg.rank === 1) {
    showNotification(`${msg.nickname || msg.user} acertou!`, "green", "guess");
  } else if (msg.rank <= 50) {
    showNotification(`${msg.nickname || msg.user}: ${msg.word} (#${msg.rank})`, "lime", "guess");
  }
}

function renderGuesses(showAll = false) {
  const container = document.getElementById("guessesList");
  const sorted = [...state.guesses].sort((a, b) => a.rank - b.rank);
  const visible = showAll ? sorted : sorted.slice(0, 50);
  const fragment = document.createDocumentFragment();
  visible.forEach(g => fragment.appendChild(createGuessRow(g)));
  container.replaceChildren(fragment);
}

function createGuessRow(g, animateEntry = false) {
  const row = document.createElement("div");
  row.className = `guess-row rank-${g.color || "red"}`;
  row.dataset.rank = String(g.rank);
  if (animateEntry) row.classList.add("guess-row-entering");

  const rank = document.createElement("span");
  rank.className = "guess-rank";
  rank.textContent = `#${g.rank}`;

  const word = document.createElement("span");
  word.className = "guess-word";
  word.textContent = g.word;

  const dica = document.createElement("span");
  dica.className = "guess-dica";
  dica.textContent = "#DICA";

  const line = document.createElement("span");
  line.className = "guess-line";

  const avatar = document.createElement("img");
  avatar.className = "guess-avatar";
  avatar.src = g.avatar || "";
  avatar.alt = "";
  avatar.onerror = function() { this.style.display = "none"; };

  const nickname = document.createElement("span");
  nickname.className = "guess-nickname";
  nickname.textContent = "@" + (g.user || g.nickname || "?");

  row.appendChild(rank);
  row.appendChild(word);
  if (g.is_hint) row.appendChild(dica);
  row.appendChild(line);
  row.appendChild(avatar);
  row.appendChild(nickname);
  return row;
}

function insertGuessRow(guess) {
  const container = document.getElementById("guessesList");
  if (!container || !guess) return;

  const existingRows = [...container.querySelectorAll(":scope > .guess-row")];
  const row = createGuessRow(guess, true);
  const nextRow = existingRows.find(item => Number(item.dataset.rank) > Number(guess.rank));
  container.insertBefore(row, nextRow || null);
  guess.justAdded = false;

  while (container.children.length > 50) container.lastElementChild.remove();
}

const RANK_MODES = ["round", "live", "weekly", "hidden"];
let rankingMode = "live";

function rankingModeLabel(mode) {
  if (mode === "weekly") return "RANKING SEMANAL";
  if (mode === "live") return "RANKING DA LIVE";
  if (mode === "hidden") return "RANKING";
  return "MAIS PALPITES";
}

function setRankingMode(view) {
  const v = view === "round" ? "round" : (view === "hidden" ? "hidden" : (view === "weekly" ? "weekly" : "live"));
  state.display.rankingView = v;
  rankingMode = v === "round" ? "guesses" : v;
  refreshRanking();
}

function applyRankingVisibility() {
  const panel = document.getElementById("winnersPanel");
  if (!panel) return;
  panel.style.display = (rankingMode === "hidden") ? "none" : "block";
}

async function fetchWinners() {
  try {
    const res = await authFetch(`/api/winners?` + Date.now());
    const data = await res.json();
    renderWinners(data.ranking || []);
  } catch (e) {}
}

async function fetchLiveRanking() {
  try {
    const res = await authFetch(`/api/ranking-live?` + Date.now());
    const data = await res.json();
    renderWinners(data.ranking || []);
  } catch (e) {
    renderWinners([]);
  }
}

function cycleRankingMode() {
  const order = ["round", "live", "weekly", "hidden"];
  const cur = state.display.rankingView === "round" ? "round" : rankingMode;
  const idx = order.indexOf(cur);
  setRankingMode(order[(idx + 1) % order.length]);
}

function refreshRanking() {
  const titleEl = document.getElementById("rankTitle");
  if (titleEl) {
    const label = titleEl.querySelector(".ranking-label");
    if (label) label.textContent = rankingModeLabel(rankingMode);
    else titleEl.textContent = rankingModeLabel(rankingMode);
  }
  applyRankingVisibility();
  if (rankingMode === "weekly") fetchWinners();
  else if (rankingMode === "live") fetchLiveRanking();
  else if (rankingMode === "guesses") renderGuessesRanking();
}

function renderWinners(ranking) {
  const container = document.getElementById("winnersContainer");
  container.innerHTML = "";
  ranking.forEach((s, idx) => {
    const entry = document.createElement("div");
    entry.className = "winner-entry" + ([" first", " second", " third"][idx] || "");
    entry.setAttribute("aria-label", `${idx + 1}º lugar`);

    const avatar = document.createElement("img");
    avatar.className = "winner-avatar";
    avatar.src = s.avatar || "";
    avatar.alt = "";
    avatar.onerror = function() { this.style.display = "none"; };

    const name = document.createElement("span");
    name.className = "winner-name";
    name.textContent = (s.winner || s.nickname || "");

    const wins = document.createElement("span");
    wins.className = "winner-guesses";
    wins.textContent = "x" + s.wins;

    entry.appendChild(avatar);
    entry.appendChild(name);
    entry.appendChild(wins);
    container.appendChild(entry);
  });
}

function renderGuessesRanking() {
  const container = document.getElementById("winnersContainer");
  if (!container) return;
  container.innerHTML = "";

  const stats = {};
  for (const g of state.guesses) {
    if (!g.user) continue;
    const key = g.user;
    if (!stats[key]) {
      stats[key] = { nickname: g.nickname || g.user, count: 0, avatar: g.avatar || "" };
    }
    stats[key].count++;
  }

  const sorted = Object.values(stats).sort((a, b) => b.count - a.count || a.nickname.localeCompare(b.nickname)).slice(0, 10);
  if (sorted.length === 0) {
    container.innerHTML = `<div style="color:#555;padding:10px;text-align:center">Nenhum palpite ainda</div>`;
    return;
  }

  sorted.forEach((s, idx) => {
    const entry = document.createElement("div");
    entry.className = "winner-entry" + ([" first", " second", " third"][idx] || "");
    entry.setAttribute("aria-label", `${idx + 1}º lugar`);

    const avatar = document.createElement("img");
    avatar.className = "winner-avatar";
    avatar.src = s.avatar || "";
    avatar.alt = "";
    avatar.onerror = function() { this.style.display = "none"; };

    const name = document.createElement("span");
    name.className = "winner-name";
    name.textContent = s.nickname || "";

    const count = document.createElement("span");
    count.className = "winner-guesses";
    count.textContent = "x" + s.count;

    entry.appendChild(avatar);
    entry.appendChild(name);
    entry.appendChild(count);
    container.appendChild(entry);
  });
}

function enablePostGame() {
  const wrap = document.getElementById("postGameBtnWrap");
  if (wrap) {
    wrap.style.display = (state.finished && state.postGameSummary) ? "block" : "none";
  }
}

function openPostGameModal() {
  renderPostGame();
  const modal = document.getElementById("postGameModal");
  if (modal) modal.style.display = "flex";
}

function closePostGameModal() {
  const modal = document.getElementById("postGameModal");
  if (modal) modal.style.display = "none";
}

function renderPostGame() {
  const summary = state.postGameSummary;
  const list = document.getElementById("pgList");
  const sub = document.getElementById("pgpSub");
  if (!summary || !summary.palavras) {
    list.innerHTML = '<div class="pg-row pg-empty">Resumo indisponivel</div>';
    sub.textContent = "";
    return;
  }
  sub.textContent = `Game #${state.currentGameId || ""} · ${summary.total_palavras_capturadas || 0} palpites capturados`;
  list.innerHTML = "";
  for (const item of summary.palavras) {
    const row = document.createElement("div");
    row.className = "pg-row" + (item.rank_proximidade === 1 ? " pg-top" : "");

    const rank = document.createElement("span");
    rank.className = "pg-rank";
    rank.textContent = `#${item.rank_proximidade}`;

    const word = document.createElement("span");
    word.className = "pg-word";
    word.textContent = item.palavra;

    const dica = document.createElement("span");
    dica.className = "pg-dica";
    dica.textContent = "#DICA";

    const line = document.createElement("span");
    line.className = "pg-line";

    row.appendChild(rank);
    row.appendChild(word);
    row.appendChild(line);

    if (item.chutado && item.avatar) {
      const av = document.createElement("img");
      av.className = "pg-avatar";
      av.src = item.avatar;
      av.alt = "";
      av.onerror = function () { this.style.display = "none"; };
      row.appendChild(av);
    }

    const user = document.createElement("span");
    user.className = "pg-user";
    user.textContent = item.chutado ? (item.nickname || item.usuario || "") : "—";
    row.appendChild(user);

    if (item.is_hint) row.appendChild(dica);

    list.appendChild(row);
  }
}

function showNotification(text, color, key = "") {
  if (key) document.querySelector(`.guess-notification[data-notification-key="${key}"]`)?.remove();
  const el = document.createElement("div");
  el.className = "guess-notification";
  if (key) el.dataset.notificationKey = key;
  el.style.borderColor = color;
  el.textContent = text;
  document.body.appendChild(el);
  setTimeout(() => { el.remove(); }, 4000);
}

function rulePrefixToken() {
  const s = (state.ttsSettings && state.ttsSettings.command_prefix) || "#";
  return s === "" ? "" : String(s);
}

function orientationMessages() {
  const p = rulePrefixToken();
  const hasP = p !== "";
  if (hasP) {
    return [
      `Participação: <b>palavra única</b>, sem espaços`,
      `Formato de palpite no chat: <b>${p}palavra</b>`,
      `Identificação do participante: <b>${p}palavra @usuario</b>`,
      `Formato alternativo com emojis: <b>💜palavra💜</b>`,
    ];
  }
  return [
    `Participação: <b>palavra única</b>, sem espaços`,
    `Formato de palpite no chat: <b>palavra</b>`,
    `Identificação do participante: <b>palavra @usuario</b>`,
    `Formato alternativo com emojis: <b>💜palavra💜</b>`,
  ];
}

let orientationInterval = null;
let orientationIdx = 0;

function startOrientationCycle() {
  stopOrientationCycle();
  const msgs = orientationMessages();
  orientationIdx = 0;
  setStartBarText(msgs[0]);
  orientationInterval = setInterval(() => {
    const list = orientationMessages();
    orientationIdx = (orientationIdx + 1) % list.length;
    setStartBarText(list[orientationIdx]);
  }, 8000);
}

function stopOrientationCycle() {
  if (orientationInterval) { clearInterval(orientationInterval); orientationInterval = null; }
}

function setStartBarText(html) {
  const startBar = document.getElementById("startBar");
  const status = document.getElementById("startStatus");
  if (startBar) startBar.style.display = "block";
  if (status) status.innerHTML = html || "";
}

function showStartBar(msg) {
  stopOrientationCycle();
  setStartBarText(msg);
}

function hideStartBar() {
  startOrientationCycle();
}

let waitingInterval = null;

function showWaitingScreen() {
  const el = document.getElementById("waitingScreen");
  if (!el) return;
  el.style.display = "flex";
  // Evita duplicar mensagens: a tela de espera assume a área principal.
  stopOrientationCycle();
  const bar = document.getElementById("startBar");
  if (bar) bar.style.display = "none";
  const aux = document.getElementById("waitingAux");
  if (aux) {
    aux.innerHTML = "A próxima partida começará em breve";
    if (waitingInterval) clearInterval(waitingInterval);
    waitingInterval = setInterval(() => {
      if (!aux || !document.getElementById("waitingScreen") || document.getElementById("waitingScreen").style.display === "none") return;
      const list = orientationMessages();
      aux.innerHTML = list[Math.floor(Math.random() * list.length)];
    }, 8000);
  }
}

function hideWaitingScreen() {
  const el = document.getElementById("waitingScreen");
  if (el) el.style.display = "none";
  if (waitingInterval) { clearInterval(waitingInterval); waitingInterval = null; }
}

async function loadGameState() {
  try {
    await loadGiftCatalog();
    const res = await authFetch(`/api/game-state`);
    const gs = await res.json();
    state.ttsSettings = gs.settings || {};
    state.activeGift = gs.active_gift || null;
    state.tensionScore = gs.tension_score || 0;
    state.isFinalBoss = !!gs.is_final_boss;
    updateTensionBar(state.tensionScore, state.isFinalBoss);
    renderActiveGift(state.activeGift);
    if (gs.active && gs.game_id) {
      hideWaitingScreen();
      document.getElementById("gameIdLabel").textContent = `#${gs.game_id}`;
      state.currentGameId = gs.game_id;
      const disp = gs.display || {};
      state.display.riddleVisible = !!disp.riddle_visible;
      if (disp.ranking_view) state.display.rankingView = disp.ranking_view;
      setRankingMode(state.display.rankingView);
      if (gs.current_riddle && gs.current_riddle.text && state.display.riddleVisible) {
        handleRiddleReady(gs.current_riddle);
      } else {
        resetRiddleCard();
      }
      state.currentRiddleStage = gs.current_riddle_stage || 0;
      state.secretLength = gs.secret_length;
      state.guesses = gs.guesses || [];
      state.hintCount = (gs.hints || []).length;
      state.finished = gs.finished;
      state.secretWord = gs.secret_word || "";
      state.sizeGift = gs.size_gift || "";
      state.sizeRevealed = !!gs.size_revealed;
      state.letterGift = gs.letter_gift || "";
      state.firstLetterRevealed = !!gs.first_letter_revealed;
      state.firstLetter = gs.first_letter || "";
      renderActiveGift(state.activeGift);
      state.tapMetaCurrent = gs.tap_meta_current || 0;
      state.tapMetaTotal = gs.tap_meta_total || 0;
      state.tapMetaReady = !!gs.tap_meta_ready;
      renderTapBar();

      document.getElementById("guessCount").textContent = state.guesses.length;
      document.getElementById("hintCount").textContent = state.hintCount;

      if (gs.finished && gs.winner) {
        state.postGameSummary = gs.post_game_summary || null;
        if (gs.winner === "Ninguém") {
          renderGameOver("Ninguém", `<span class="end-icon">✖</span> Partida encerrada sem vencedor`);
        } else {
          const winAvatar = gs.guesses && gs.guesses.find(g => g.word === gs.secret_word);
          const avUrl = winAvatar ? (winAvatar.avatar || '') : '';
          renderGameOver(gs.winner, `<img src="${avUrl}" class="winner-av" onerror="this.style.display='none'"><span>🏆 ${gs.winner}</span><div class="winner-msg">Acertou a Palavra Secreta!</div>`);
        }
        showStartBar("Jogo finalizado! Aguardando a próxima partida...");
      } else {
        hideStartBar();
      }
      enablePostGame();

      renderBoxes();
      renderGuesses(state.finished);
      refreshRanking();
      stopLetterGiftPromptCycle();
      startLetterGiftPromptCycle();
    } else {
      // Sem partida ativa (live conectada ou offline): tela de espera central.
      resetRiddleCard();
      showWaitingScreen();
    }
  } catch (e) {}
}

refreshRanking();
loadGameState();
renderBoxes();

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") {
    guessHighlightQueue = [];
    guessHighlightShowing = false;
    document.getElementById("guessIncomingSlot").replaceChildren();
    rouletteQueue = [];
    rouletteShowing = false;
    dicaQueue = [];
    dicaShowing = false;
    loadGameState();
  }
});



function getGiftLevel(gName, hintGifts) {
  if (!hintGifts || hintGifts.length <= 1) return "MÉDIA";
  const diamonds = hintGifts.map(getGiftDiamonds);
  const minD = Math.min(...diamonds);
  const maxD = Math.max(...diamonds);
  if (maxD === minD) return "MÉDIA";
  const d = getGiftDiamonds(gName);
  const ratio = (d - minD) / (maxD - minD || 1);
  if (ratio <= 0.25) return "LONGE";
  if (ratio <= 0.5) return "MÉDIA";
  return "PRÓXIMA";
}

let highlightInterval = null;
let currentHighlightIdx = 0;
let dicaWordResizeObserver = null;

function fitDicaWord(element) {
  if (!element || !element.textContent) return;
  const sourceText = element.textContent;
  const text = sourceText.toLocaleUpperCase("pt-BR");
  const available = element.clientWidth;
  if (!available) return;
  // Recomeça do tamanho definido no CSS para também poder crescer ao ampliar a janela.
  element.style.removeProperty("font-size");
  const style = getComputedStyle(element);
  const canvas = fitDicaWord.canvas || (fitDicaWord.canvas = document.createElement("canvas"));
  const context = canvas.getContext("2d");
  if (!context) return;
  const weight = style.fontWeight || "900";
  const family = style.fontFamily || "sans-serif";
  const letterSpacing = parseFloat(style.letterSpacing) || 0;
  const maxSize = parseFloat(style.fontSize) || 24;
  const minSize = 10;
  const words = text.split(/\s+/).filter(Boolean);
  const fitsWord = (word, size) => {
    context.font = `${weight} ${size}px ${family}`;
    return context.measureText(word).width + Math.max(0, word.length - 1) * letterSpacing <= available * 0.96;
  };
  const fits = size => words.every(word => fitsWord(word, size));
  let low = minSize;
  let high = maxSize;
  if (!fits(low)) {
    // Para tokens extremos, cria oportunidades de quebra em linhas equilibradas,
    // mantendo o conteúdo textual intacto e evitando uma última letra isolada.
    const breakOffsets = new Map();
    for (let wordIndex = 0; wordIndex < words.length; wordIndex++) {
      const word = words[wordIndex];
      if (fitsWord(word, minSize)) continue;
      const chars = Array.from(word);
      let balancedOffsets = null;
      for (let lineCount = 2; lineCount <= chars.length && !balancedOffsets; lineCount++) {
        const lineSize = Math.floor(chars.length / lineCount);
        const longerLines = chars.length % lineCount;
        const offsets = [];
        let start = 0;
        let fitsBalancedLines = true;
        for (let line = 0; line < lineCount; line++) {
          const size = lineSize + (line < longerLines ? 1 : 0);
          const end = start + size;
          if (!fitsWord(chars.slice(start, end).join(""), maxSize)) {
            fitsBalancedLines = false;
            break;
          }
          if (line < lineCount - 1) offsets.push(end);
          start = end;
        }
        if (fitsBalancedLines) balancedOffsets = offsets;
      }
      if (balancedOffsets) breakOffsets.set(wordIndex, balancedOffsets);
    }

    if (breakOffsets.size) {
      const nodes = [];
      let wordIndex = 0;
      for (const part of sourceText.split(/(\s+)/)) {
        const isWhitespace = !part || /^\s+$/.test(part);
        const offsets = isWhitespace ? null : breakOffsets.get(wordIndex++);
        if (!offsets) {
          nodes.push(document.createTextNode(part));
          continue;
        }
        const chars = Array.from(part);
        const points = new Set(offsets);
        let chunk = "";
        for (let index = 0; index < chars.length; index++) {
          chunk += chars[index];
          if (points.has(index + 1)) {
            nodes.push(document.createTextNode(chunk), document.createElement("wbr"));
            chunk = "";
          }
        }
        if (chunk) nodes.push(document.createTextNode(chunk));
      }
      element.replaceChildren(...nodes);
      element.style.fontSize = `${maxSize}px`;
    } else {
      element.style.fontSize = `${minSize}px`;
    }
    return;
  }
  for (let i = 0; i < 12; i++) {
    const middle = (low + high) / 2;
    if (fits(middle)) low = middle;
    else high = middle;
  }
  element.style.fontSize = `${low}px`;
}

function observeDicaWord(element) {
  if (!element || dicaWordResizeObserver || typeof ResizeObserver === "undefined") return;
  dicaWordResizeObserver = new ResizeObserver(() => fitDicaWord(element));
  dicaWordResizeObserver.observe(element);
}

function startSequentialHighlight() {
  if (highlightInterval) clearInterval(highlightInterval);
  const cards = document.querySelectorAll(".dica-card");
  if (!cards || cards.length === 0) return;

  cards.forEach(card => card.classList.remove("highlight-scan"));
  const activeCard = cards[currentHighlightIdx % cards.length];
  if (activeCard) activeCard.classList.add("highlight-scan");

  highlightInterval = setInterval(() => {
    const cards = document.querySelectorAll(".dica-card");
    if (!cards || cards.length === 0) return;
    cards.forEach(card => card.classList.remove("highlight-scan"));
    currentHighlightIdx = (currentHighlightIdx + 1) % cards.length;
    const activeCard = cards[currentHighlightIdx];
    if (activeCard) activeCard.classList.add("highlight-scan");
  }, 3000);
}

let dicaQueue = [];
let dicaShowing = false;

function showDicaOverlay(giftName, user, hintWord) {
  try {
    dicaQueue.push({ giftName, user, hintWord });
    processDicaQueue();
  } catch (err) {
    reportWebGameError("webgame.hint_overlay.failed", "Falha ao exibir a sobreposição de dica.", err);
    showNotification("Não foi possível exibir a dica.", "red");
  }
}

function processDicaQueue() {
  try {
    if (dicaShowing || dicaQueue.length === 0) return;
    dicaShowing = true;

    if (document.hidden) {
      dicaQueue = [];
      dicaShowing = false;
      return;
    }

    const current = dicaQueue.shift();
    const overlay = document.getElementById("dicaOverlay");
    if (!overlay) {
      dicaShowing = false;
      return;
    }

    const giftNameEl = document.getElementById("dicaGiftName");
    const userEl = document.getElementById("dicaUser");
    const wordEl = document.getElementById("dicaWord");

    if (giftNameEl) giftNameEl.textContent = getGiftPtName(current.giftName);
    if (userEl) {
      const userName = String(current.user || "Espectador").trim();
      userEl.textContent = `${userName} liberou uma dica!`;
    }
    if (wordEl) {
      wordEl.textContent = current.hintWord;
      observeDicaWord(wordEl);
      requestAnimationFrame(() => fitDicaWord(wordEl));
    }

    // Reset countdown bar animation
    const countdownBar = overlay.querySelector(".dica-countdown-bar");
    if (countdownBar) {
      countdownBar.style.animation = "none";
      countdownBar.offsetHeight; // trigger reflow
      countdownBar.style.animation = "";
    }

    overlay.classList.remove("hiding");
    overlay.style.display = "flex";

    setTimeout(() => {
      overlay.classList.add("hiding");
      setTimeout(() => {
        overlay.style.display = "none";
        dicaShowing = false;
        setTimeout(processDicaQueue, 400);
      }, 500);
    }, 2500);
  } catch (err) {
    reportWebGameError("webgame.hint_queue.failed", "Falha ao processar a fila de dicas.", err);
    showNotification("Não foi possível processar a fila de dicas.", "red");
    dicaShowing = false;
  }
}
