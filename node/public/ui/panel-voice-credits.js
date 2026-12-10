let elevenChatVoices = [];
let elevenCreditCosts = new Map();
const friendlyTtsVoiceStyles = {
  Zephyr: "Clara e brilhante", Puck: "Animada", Charon: "Informativa", Kore: "Firme",
  Fenrir: "Empolgada", Leda: "Jovem", Orus: "Firme", Aoede: "Leve",
  Callirrhoe: "Descontraída", Autonoe: "Clara e brilhante", Enceladus: "Sopro leve",
  Iapetus: "Clara", Umbriel: "Descontraída", Algieba: "Suave", Despina: "Suave",
  Erinome: "Clara", Algenib: "Rouca", Rasalgethi: "Informativa", Laomedeia: "Animada",
  Achernar: "Suave", Alnilam: "Firme", Schedar: "Equilibrada", Gacrux: "Madura",
  Pulcherrima: "Direta", Achird: "Amigável", Zubenelgenubi: "Casual", Vindemiatrix: "Gentil",
  Sadachbia: "Viva", Sadaltager: "Bem informada", Sulafat: "Acolhedora",
  pf_dora: "Dora · feminina", pm_alex: "Alex · masculina", pm_santa: "Santa · masculina",
};
function friendlyTtsVoiceName(voice) {
  const key = String(voice.key || "");
  if (key.startsWith("p") && key.includes("_") && friendlyTtsVoiceStyles[key])
    return friendlyTtsVoiceStyles[key].split(" · ")[0];
  if (friendlyTtsVoiceStyles[key]) return `${friendlyTtsVoiceStyles[key]} · ${key}`;
  const raw = String(voice.label || key).replace(/\s*[—–]\s*.+$/u, "").replace(/\s+-\s+.+$/u, "").replace(/\s+/gu, " ").trim();
  const chars = [...raw];
  return chars.length > 30 ? `${chars.slice(0, 29).join("")}…` : raw;
}
let ttsCreditPublicKey = "";
let ttsCreditAccountEmail = "";
let ttsCreditCheckoutPackage = null;
let ttsCreditMp = null;
let ttsCreditCardForm = null;
let ttsCreditCardUnmountPromise = Promise.resolve();
let ttsCreditCardUnmountResolve = null;
let ttsCreditCardMountPromise = null;
let ttsCreditCheckoutSubmitting = false;
let ttsCreditCheckoutPaymentPending = false;
let ttsCreditCheckoutCompleted = false;
let ttsCreditCheckoutPaymentMethod = "";
let ttsCreditCheckoutSession = 0;
const ttsCreditPaymentPolls = new Map();
let ttsMpSdkPromise = null;
let creditBalanceRefreshInFlight = false;
let ttsCreditsUnlimited = false;
async function loadElevenChatVoices() {
  const box = document.getElementById("elevenChatBox");
  const select = document.getElementById("elevenChatVoice");
  const test = document.getElementById("elevenChatTest");
  const status = document.getElementById("elevenChatStatus");
  try {
    const data = await apiFetch("/api/tts/elevenlabs");
    if (!data.success) throw new Error("Não foi possível carregar as vozes.");
    box.dataset.enabled = data.enabled ? "true" : "false";
    box.hidden = !data.enabled;
    await loadVoiceCredits();
    if (!data.enabled) { syncChatVoiceStrategy(); return; }
    elevenChatVoices = (data.models || []).flatMap(model => (model.voices || []).map(voice => ({
      ...voice, model_id: model.id,
      credits_per_150_chars: Number(elevenCreditCosts.get(model.id) ?? model.credits_per_150_chars ?? voice.credits_per_150_chars ?? 0),
    }))).sort((a, b) => a.credits_per_150_chars - b.credits_per_150_chars
      || friendlyTtsVoiceName(a).localeCompare(friendlyTtsVoiceName(b), "pt-BR"));
    select.replaceChildren(new Option("Usar a voz padrão do painel", ""));
    const groups = [
      { label: "Menor consumo · até ×0,1", test: rate => rate > 0 && rate <= 15 },
      { label: "Consumo reduzido · acima de ×0,1 até ×0,5", test: rate => rate > 15 && rate <= 75 },
      { label: "Consumo padrão · acima de ×0,5 até ×1", test: rate => rate > 75 && rate <= 150 },
      { label: "Maior consumo · acima de ×1", test: rate => rate > 150 },
      { label: "Tarifa não definida", test: rate => rate <= 0 },
    ];
    groups.forEach(group => {
      const entries = elevenChatVoices.map((voice, index) => ({ voice, index }))
        .filter(({ voice }) => group.test(voice.credits_per_150_chars));
      if (!entries.length) return;
      const optgroup = document.createElement("optgroup");
      optgroup.label = group.label;
      entries.forEach(({ voice, index }) => {
      const rate = Number(voice.credits_per_150_chars || 0);
      const multiplier = rate / 150;
      const multiplierLabel = multiplier.toLocaleString("pt-BR", { maximumFractionDigits: 2 });
      const option = new Option(friendlyTtsVoiceName(voice), String(index));
      option.dataset.modelId = voice.model_id;
      option.dataset.voiceId = voice.key;
      option.dataset.costMultiplier = multiplierLabel;
      option.dataset.costRate = String(rate);
      option.dataset.costTier = rate > 0 ? (multiplier <= 0.1 ? "low" : multiplier <= 1 ? "standard" : "high") : "unavailable";
        optgroup.append(option);
      });
      select.append(optgroup);
    });
    const selectedIndex = elevenChatVoices.findIndex(voice => voice.model_id === data.model_id && voice.key === data.voice_id);
    select.value = selectedIndex >= 0 ? String(selectedIndex) : "";
    select.dataset.saved = select.value;
    select.disabled = elevenChatVoices.length === 0;
    select.closest(".field").hidden = elevenChatVoices.length <= 1;
    test.disabled = selectedIndex < 0;
    renderSelectedVoiceCreditRate();
    status.textContent = data.catalog_error ? "Não foi possível carregar parte do catálogo de vozes. Recarregue o painel para tentar novamente."
      : !elevenChatVoices.length && Number(data.unpriced_voice_count) > 0 ? "Vozes aprovadas aguardam a definição de uma tarifa em TikCoins pelo administrador."
      : !elevenChatVoices.length ? "Nenhuma voz foi liberada pelo administrador no momento."
      : selectedIndex >= 0 || !data.voice_id ? "" : "A voz selecionada não está mais disponível. Escolha outra voz ou volte à voz padrão.";
    syncChatVoiceStrategy();
  } catch {
    box.dataset.enabled = "false";
    status.textContent = "Não foi possível carregar as vozes adicionais. Recarregue o painel para tentar novamente.";
    select.disabled = true;
    test.disabled = true;
    syncChatVoiceStrategy();
  }
}

async function loadVoiceCredits() {
  const packages = document.getElementById("voiceCreditPackages");
  const history = document.getElementById("voiceCreditHistory");
  const status = document.getElementById("voiceCreditStatus");
  try {
    const data = await apiFetch("/api/tts/credits");
    if (!data?.success) throw new Error("Falha ao carregar TikCoins");
    ttsCreditsUnlimited = data.credits_unlimited === true;
    setTtsCreditBalance(data.balance, ttsCreditsUnlimited);
    ttsCreditPublicKey = typeof data.checkout?.public_key === "string" ? data.checkout.public_key : "";
    ttsCreditAccountEmail = typeof data.account_email === "string" ? data.account_email : "";
    elevenCreditCosts = new Map((data.model_costs || []).map(item => [item.model_id, Number(item.credits_per_150_chars)]));
    packages.replaceChildren();
    const availablePackages = data.packages || [];
    const packageSection = document.getElementById("creditPackagesSection");
    const rechargeButton = document.querySelector(".tp-credit-overview-actions .btn-primary");
    packageSection.hidden = ttsCreditsUnlimited;
    if (rechargeButton) rechargeButton.hidden = ttsCreditsUnlimited;
    document.getElementById("voiceCreditPackagesEmpty").hidden = ttsCreditsUnlimited || availablePackages.length > 0;
    availablePackages.filter(() => !ttsCreditsUnlimited).forEach(item => {
      const card = document.createElement("article"); card.className = "tp-credit-package";
      const title = document.createElement("h3"); title.textContent = item.name;
      const quantityLabel = document.createElement("span"); quantityLabel.className = "tp-credit-package-label"; quantityLabel.textContent = "Créditos no pacote";
      const quantity = document.createElement("strong"); quantity.className = "tp-credit-package-quantity"; quantity.textContent = `${Number(item.credits).toLocaleString("pt-BR")} TikCoins`;
      const price = document.createElement("strong"); price.className = "tp-credit-package-price"; price.textContent = Number(item.price).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
      const button = document.createElement("button");
      button.type = "button";
      button.className = "btn btn-primary tp-credit-package-buy";
      button.textContent = "Comprar TikCoins";
      button.setAttribute("aria-label", `Comprar ${item.name}: ${Number(item.credits).toLocaleString("pt-BR")} TikCoins por ${Number(item.price).toLocaleString("pt-BR", { style: "currency", currency: "BRL" })}`);
      button.addEventListener("click", () => openTtsCreditCheckout(item));
      card.append(title, quantityLabel, quantity, price, button);
      packages.append(card);
    });
    history.replaceChildren();
    const recentLedger = data.ledger || [];
    const recentConsumption = recentLedger.filter(item => item.kind === "usage")
      .reduce((total, item) => total + Math.abs(Number(item.amount || 0)), 0);
    const recentConsumptionLabel = document.getElementById("voiceCreditRecentConsumption")?.parentElement?.querySelector("span");
    if (recentConsumptionLabel) recentConsumptionLabel.textContent = ttsCreditsUnlimited
      ? "Cobranças atuais de vozes adicionais" : "Consumo nas movimentações exibidas";
    document.getElementById("voiceCreditRecentConsumption").textContent = ttsCreditsUnlimited
      ? "Isento · sem débito de TikCoins" : `${recentConsumption.toLocaleString("pt-BR")} TikCoins`;
    if (!recentLedger.length) {
      const empty = document.createElement("p"); empty.className = "tp-credit-empty"; empty.textContent = "Ainda não há movimentações nesta carteira.";
      history.append(empty);
    }
    recentLedger.forEach(item => {
      const row = document.createElement("article"); row.className = "tp-credit-history-row";
      const value = Number(item.amount || 0);
      row.dataset.flow = value > 0 ? "credit" : "debit";
      const details = document.createElement("div"); details.className = "tp-credit-history-details";
      const title = document.createElement("strong");
      const source = document.createElement("span");
      const time = document.createElement("time"); time.dateTime = String(item.created_at || ""); time.textContent = formatTtsCreditDate(item.created_at);
      const state = document.createElement("span"); state.className = "tp-credit-history-state";
      if (item.kind === "usage") {
        title.textContent = "Consumo de voz";
        source.textContent = `Voz adicional · ${Number(item.unit_count || 0).toLocaleString("pt-BR")} caracteres`;
        state.textContent = "Concluído";
      } else if (item.kind === "purchase") {
        title.textContent = "Recarga de TikCoins";
        source.textContent = "Pacote confirmado";
        state.textContent = "Confirmada";
      } else if (item.kind === "purchase_reversal") {
        title.textContent = "Estorno de recarga";
        source.textContent = "Estorno registrado";
        state.textContent = "Estornada";
      } else {
        title.textContent = "Ajuste de saldo";
        source.textContent = "Ajuste manual";
        state.textContent = "Registrado";
      }
      details.append(title, source, time);
      const amount = document.createElement("strong"); amount.className = "tp-credit-history-amount";
      amount.textContent = `${value > 0 ? "+" : ""}${value.toLocaleString("pt-BR")} TikCoins`;
      state.dataset.flow = value > 0 ? "credit" : "debit";
      row.append(details, state, amount); history.append(row);
    });
    renderTtsCreditModelCosts(data.model_costs || []);
    const paymentResult = new URLSearchParams(location.search).get("tts-credit");
    if (paymentResult === "success") status.textContent = "Pagamento recebido. O saldo será atualizado após a confirmação do Mercado Pago.";
    else if (paymentResult === "pending") status.textContent = "Pagamento pendente. Os TikCoins entram após a confirmação.";
    else if (paymentResult === "failure") status.textContent = "Pagamento não concluído. Você pode tentar novamente.";
    else status.textContent = ttsCreditsUnlimited
      ? "Esta conta Super Admin pode usar as vozes adicionais sem limite de TikCoins. O uso de APIs segue registrado nos custos da plataforma."
      : availablePackages.length ? "Os TikCoins são adicionados após a confirmação do pagamento." : "";
  } catch {
    status.textContent = "Não foi possível carregar o saldo e os pacotes de TikCoins.";
  }
}

function setTtsCreditBalance(value, unlimited = ttsCreditsUnlimited) {
  const formatted = unlimited ? "APIs ilimitadas" : `${Number(value || 0).toLocaleString("pt-BR")} TikCoins`;
  const pageBalance = document.getElementById("voiceCreditBalance");
  const headerBalance = document.getElementById("ttsCreditHeaderBalance");
  const pageUnit = pageBalance?.parentElement?.querySelector("span");
  if (pageBalance) pageBalance.textContent = unlimited ? "Ilimitado" : Number(value || 0).toLocaleString("pt-BR");
  if (pageUnit) pageUnit.textContent = unlimited ? "uso de APIs" : "TikCoins";
  if (headerBalance) headerBalance.textContent = formatted;
}

async function refreshTtsCreditBalance() {
  if (creditBalanceRefreshInFlight || document.visibilityState === "hidden") return;
  creditBalanceRefreshInFlight = true;
  try {
    const data = await apiFetch("/api/tts/credits");
    if (data?.success) {
      ttsCreditsUnlimited = data.credits_unlimited === true;
      setTtsCreditBalance(data.balance, ttsCreditsUnlimited);
    }
  } catch {} finally { creditBalanceRefreshInFlight = false; }
}

setInterval(refreshTtsCreditBalance, 15000);
refreshTtsCreditBalance();
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") refreshTtsCreditBalance();
});

function genericTtsCostTier(multiplier) {
  if (multiplier <= 0.1) return "Faixa econômica";
  if (multiplier <= 0.5) return "Faixa reduzida";
  if (multiplier <= 1) return "Faixa padrão";
  return "Faixa intensiva";
}

function formatTtsCreditDate(value) {
  const raw = String(value || "");
  if (!raw) return "Data indisponível";
  const date = new Date(raw.includes("T") ? raw : `${raw.replace(" ", "T")}Z`);
  return Number.isNaN(date.getTime()) ? raw : new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeStyle: "short" }).format(date);
}

function renderTtsCreditModelCosts(costs) {
  const root = document.getElementById("voiceCreditModelCosts");
  root.replaceChildren();
  const uniqueRates = [...new Set(costs.map(item => Number(item.credits_per_150_chars || 0)))].filter(rate => rate > 0).sort((a, b) => a - b);
  if (!uniqueRates.length) {
    const empty = document.createElement("p"); empty.className = "tp-credit-empty"; empty.textContent = "Nenhum valor de consumo está disponível no momento.";
    root.append(empty); return;
  }
  const tierCounts = new Map();
  uniqueRates.forEach(rate => {
    const multiplier = rate / 150;
    const tier = genericTtsCostTier(multiplier);
    const tierCount = (tierCounts.get(tier) || 0) + 1;
    tierCounts.set(tier, tierCount);
    const row = document.createElement("article"); row.className = "tp-credit-model-cost-row";
    const name = document.createElement("strong"); name.textContent = `${tier}${tierCount > 1 ? ` ${tierCount}` : ""}`;
    const rateLabel = document.createElement("span"); rateLabel.textContent = rate > 0 ? `${rate.toLocaleString("pt-BR")} TikCoins / 150 caracteres` : "Tarifa não definida";
    const multiplierLabel = document.createElement("span"); multiplierLabel.className = "tp-voice-cost-badge";
    multiplierLabel.dataset.costTier = multiplier <= 0.1 ? "low" : multiplier <= 1 ? "standard" : "high";
    multiplierLabel.textContent = rate > 0 ? `×${multiplier.toLocaleString("pt-BR", { maximumFractionDigits: 2 })}` : "—";
    const example = document.createElement("small");
    example.textContent = rate > 0 ? `60 caracteres: cerca de ${Math.max(1, Math.ceil(60 * rate / 150)).toLocaleString("pt-BR")} TikCoins` : "Sem cobrança estimável até a tarifa ser definida.";
    row.append(name, multiplierLabel, rateLabel, example); root.append(row);
  });
}

function scrollToCreditSection(id) {
  document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" });
}

function renderSelectedVoiceCreditRate() {
  const option = document.getElementById("elevenChatVoice")?.selectedOptions[0];
  const modelId = option?.dataset.modelId;
  const rate = modelId ? elevenCreditCosts.get(modelId) : null;
  const multiplier = Number(rate || 0) / 150;
  const multiplierLabel = multiplier.toLocaleString("pt-BR", { maximumFractionDigits: 2 });
  const details = document.getElementById("voiceCreditRate");
  details.replaceChildren();
  if (!modelId) {
    details.textContent = "A voz padrão não consome TikCoins.";
    renderVoiceCreditEstimate();
    return;
  }
  if (!(rate > 0)) {
    details.textContent = "Esta voz ainda não está disponível para uso com TikCoins.";
    renderVoiceCreditEstimate();
    return;
  }
  const heading = document.createElement("span");
  heading.className = "tts-credit-rate-heading";
  const voiceName = document.createElement("strong");
  voiceName.textContent = "Voz selecionada";
  const multiplierBadge = document.createElement("span");
  multiplierBadge.className = "tp-voice-cost-badge";
  multiplierBadge.dataset.costTier = option.dataset.costTier || "standard";
  multiplierBadge.textContent = `×${multiplierLabel}`;
  heading.append(voiceName, multiplierBadge);
  const amount = document.createElement("span");
  amount.textContent = `Custo: ${rate} TikCoins por 150 caracteres.`;
  const perCharacter = document.createElement("small");
  perCharacter.textContent = `Média de ${multiplierLabel} TikCoin por caractere.`;
  details.append(heading, amount, perCharacter);
  renderVoiceCreditEstimate();
}

function renderVoiceCreditEstimate() {
  const output = document.getElementById("voiceCreditEstimate");
  const input = document.getElementById("voiceCreditEstimateText");
  if (!output || !input) return;
  const option = document.getElementById("elevenChatVoice")?.selectedOptions[0];
  const modelId = option?.dataset.modelId;
  const rate = modelId ? Number(elevenCreditCosts.get(modelId) || 0) : 0;
  const tagMatch = input.value.match(/(?:^|\s)#([\p{L}\p{N}_-]{1,32})[.!?…]*\s*$/u);
  const tagAliases = new Set(["grito", "gritando", "gritar", "feliz", "alegre", "animado", "animada", "empolgado", "empolgada", "triste", "deprimido", "deprimida", "raiva", "bravo", "brava", "irritado", "irritada", "sussurro", "sussurrando", "sussurrar", "medo", "assustado", "assustada", "surpresa", "surpreso", "rindo", "risada", "rir", "sarcastico", "sarcastica", "calmo", "calma", "curioso", "curiosa", "chorando", "choro"]);
  const tagName = tagMatch?.[1].normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
  const spokenText = (tagMatch && tagAliases.has(tagName)
    ? input.value.slice(0, tagMatch.index)
    : input.value).trim();
  const characters = [...spokenText].slice(0, 150).length;
  if (!input.value.trim()) {
    output.textContent = "Digite uma mensagem para ver a estimativa.";
  } else if (!modelId) {
    output.textContent = "A voz padrão do painel não consome TikCoins.";
  } else if (!(rate > 0)) {
    output.textContent = "Esta voz ainda não está disponível para uso com TikCoins.";
  } else if (!characters) {
    output.textContent = "A hashtag de emoção não é falada nem cobrada.";
  } else {
    const cost = Math.max(1, Math.ceil(characters * rate / 150));
    const truncated = [...spokenText].length > 150;
    output.textContent = `≈ ${cost} TikCoin${cost === 1 ? "" : "s"}${truncated ? " · limite de 150 caracteres aplicado" : ""}`;
  }
}

function loadTtsMercadoPagoSdk() {
  if (window.MercadoPago) return Promise.resolve();
  if (ttsMpSdkPromise) return ttsMpSdkPromise;
  ttsMpSdkPromise = new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = "https://sdk.mercadopago.com/js/v2";
    script.async = true;
    script.onload = () => window.MercadoPago ? resolve() : reject(new Error("SDK indisponível"));
    script.onerror = () => reject(new Error("Não foi possível carregar o checkout seguro do Mercado Pago."));
    document.head.append(script);
  }).catch(error => { ttsMpSdkPromise = null; throw error; });
  return ttsMpSdkPromise;
}

function formatTtsCreditPrice(item = ttsCreditCheckoutPackage) {
  const cents = Number(item?.price_cents);
  const price = Number.isFinite(cents) && cents > 0 ? cents / 100 : Number(item?.price || 0);
  return price.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
}

function setTtsCreditPaymentStatus(message, state = "info") {
  const status = document.getElementById("ttsCreditPaymentStatus");
  status.textContent = message;
  status.dataset.state = state;
}

function updateTtsCreditPaymentActions() {
  const disabled = ttsCreditCheckoutSubmitting || ttsCreditCheckoutPaymentPending || ttsCreditCheckoutCompleted;
  document.getElementById("ttsPixCreate").disabled = disabled;
  document.getElementById("ttsMpSubmit").disabled = disabled;
}

function formatTtsPixExpiration(value) {
  if (!value) return "";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "" : `Pix válido até ${date.toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" })}.`;
}

async function openTtsCreditCheckout(item) {
  await ttsCreditCardUnmountPromise;
  ttsCreditCheckoutSession++;
  ttsCreditCheckoutPackage = item;
  const dialog = document.getElementById("ttsCreditCheckoutDialog");
  const cardTab = document.getElementById("ttsCreditCardTab");
  const pixTab = document.getElementById("ttsCreditPixTab");
  const price = formatTtsCreditPrice(item);
  document.getElementById("ttsCreditOrderQuantity").textContent = `${Number(item.credits).toLocaleString("pt-BR")} TikCoins`;
  document.getElementById("ttsCreditOrderName").textContent = String(item.name || "Recarga de saldo");
  document.getElementById("ttsCreditOrderPrice").textContent = price;
  document.getElementById("ttsPixOrderAmount").textContent = price;
  document.getElementById("ttsPixCreate").querySelector("span").textContent = `Gerar Pix de ${price}`;
  document.getElementById("ttsMpSubmit").querySelector("span").textContent = `Pagar ${price}`;
  document.getElementById("ttsCreditCheckoutDialog").dataset.paymentState = "ready";
  ttsCreditCheckoutSubmitting = false;
  ttsCreditCheckoutPaymentPending = false;
  ttsCreditCheckoutCompleted = false;
  ttsCreditCheckoutPaymentMethod = "";
  updateTtsCreditPaymentActions();
  setTtsCreditPaymentStatus("Escolha como deseja pagar esta recarga.");
  document.getElementById("ttsPixResult").hidden = true;
  document.getElementById("ttsPixQr").hidden = false;
  document.getElementById("ttsPixQr").src = "";
  document.getElementById("ttsPixCode").value = "";
  document.getElementById("ttsPixExpiration").hidden = true;
  document.getElementById("ttsPixExpiration").textContent = "";
  document.getElementById("ttsPixPaymentState").dataset.state = "pending";
  document.getElementById("ttsPixPaymentStateText").textContent = "Aguardando pagamento";
  document.getElementById("ttsPixCopy").querySelector("span").textContent = "Copiar código Pix";
  document.getElementById("ttsPixCpf").value = "";
  document.getElementById("ttsPixCpf").setCustomValidity("");
  document.getElementById("ttsMpEmail").value = ttsCreditAccountEmail;
  document.getElementById("ttsMpCardholder").value = "";
  document.getElementById("ttsMpIdentificationNumber").value = "";
  cardTab.hidden = !ttsCreditPublicKey;
  pixTab.hidden = false;
  if (typeof dialog.showModal === "function") dialog.showModal();
  else { document.getElementById("voiceCreditStatus").textContent = "Seu navegador não oferece suporte ao checkout seguro."; return; }
  selectTtsCreditMethod("pix");
}

function selectTtsCreditMethod(method) {
  if (method === "card" && !ttsCreditPublicKey) method = "pix";
  const cardSelected = method === "card";
  document.getElementById("ttsCreditCardTab").classList.toggle("is-active", cardSelected);
  document.getElementById("ttsCreditCardTab").setAttribute("aria-selected", String(cardSelected));
  document.getElementById("ttsCreditPixTab").classList.toggle("is-active", !cardSelected);
  document.getElementById("ttsCreditPixTab").setAttribute("aria-selected", String(!cardSelected));
  document.getElementById("ttsCreditCardForm").hidden = !cardSelected;
  document.getElementById("ttsCreditPixPanel").hidden = cardSelected;
  document.getElementById("ttsCreditCheckoutDialog").dataset.method = cardSelected ? "card" : "pix";
  if (cardSelected && !ttsCreditCardForm && !ttsCreditCardMountPromise) {
    const mountPromise = ttsCreditCardUnmountPromise.then(mountTtsCreditCardForm);
    ttsCreditCardMountPromise = mountPromise;
    mountPromise.catch(() => {
      setTtsCreditPaymentStatus("Não foi possível carregar o formulário do cartão. Tente novamente ou escolha Pix.", "error");
    }).finally(() => {
      if (ttsCreditCardMountPromise === mountPromise) ttsCreditCardMountPromise = null;
    });
  }
}

async function mountTtsCreditCardForm() {
  const item = ttsCreditCheckoutPackage;
  if (!item || !ttsCreditPublicKey) return;
  const status = document.getElementById("ttsCreditPaymentStatus");
  status.textContent = "Carregando formulário seguro…";
  await loadTtsMercadoPagoSdk();
  if (!document.getElementById("ttsCreditCheckoutDialog").open || item !== ttsCreditCheckoutPackage) return;
  try { ttsCreditCardForm?.unmount?.(); } catch {}
  ttsCreditMp = new window.MercadoPago(ttsCreditPublicKey, { locale: "pt-BR" });
  document.getElementById("ttsMpEmail").value = ttsCreditAccountEmail;
  ttsCreditCardForm = ttsCreditMp.cardForm({
    amount: (Number(item.price_cents || Math.round(Number(item.price) * 100)) / 100).toFixed(2),
    iframe: true,
    form: {
      id: "ttsCreditCardForm",
      cardNumber: { id: "ttsMpCardNumber", placeholder: "Número do cartão", style: { color: "#f4f7fb", fontFamily: "Arial, sans-serif", fontSize: "16px", fontWeight: "500", placeholderColor: "#8795a8" } },
      expirationDate: { id: "ttsMpExpiration", placeholder: "MM/AA", mode: "short", style: { color: "#f4f7fb", fontFamily: "Arial, sans-serif", fontSize: "16px", fontWeight: "500", placeholderColor: "#8795a8" } },
      securityCode: { id: "ttsMpSecurity", placeholder: "CVV", style: { color: "#f4f7fb", fontFamily: "Arial, sans-serif", fontSize: "16px", fontWeight: "500", placeholderColor: "#8795a8" } },
      cardholderName: { id: "ttsMpCardholder", placeholder: "Nome impresso no cartão" },
      issuer: { id: "ttsMpIssuer", placeholder: "Banco emissor" },
      installments: { id: "ttsMpInstallments", placeholder: "Parcelas" },
      identificationType: { id: "ttsMpIdentificationType", placeholder: "Tipo de documento" },
      identificationNumber: { id: "ttsMpIdentificationNumber", placeholder: "Número do documento" },
      cardholderEmail: { id: "ttsMpEmail", placeholder: "E-mail do titular" },
    },
    callbacks: {
      onFormMounted: error => {
        if (error) setTtsCreditPaymentStatus("Não foi possível carregar o formulário do cartão. Tente novamente ou escolha Pix.", "error");
        else setTtsCreditPaymentStatus("Preencha os dados para pagar à vista no cartão.");
      },
      onFormUnmounted: () => { ttsCreditCardUnmountResolve?.(); },
      onSubmit: async event => {
        event.preventDefault();
        const formData = ttsCreditCardForm.getCardFormData();
        const documentNumber = String(formData.identificationNumber || "").replace(/\D/g, "");
        const documentType = documentNumber.length === 11 ? "CPF" : documentNumber.length === 14 ? "CNPJ" : "";
        if (!documentType) {
          setTtsCreditPaymentStatus("Informe CPF com 11 números ou CNPJ com 14 números do titular do cartão.", "error");
          document.getElementById("ttsMpIdentificationNumber").focus();
          return;
        }
        await submitTtsCreditPayment({ payment_method: "card", identification_type: documentType,
          identification_number: documentNumber, card: {
            token: formData.token, payment_method_id: formData.paymentMethodId,
            issuer_id: formData.issuerId,
          } });
      },
    },
  });
}

async function submitTtsCreditPayment(payload) {
  const activeButton = payload.payment_method === "pix" ? document.getElementById("ttsPixCreate") : document.getElementById("ttsMpSubmit");
  if (ttsCreditCheckoutSubmitting || ttsCreditCheckoutPaymentPending || ttsCreditCheckoutCompleted) return;
  ttsCreditCheckoutSubmitting = true;
  ttsCreditCheckoutPaymentMethod = payload.payment_method;
  activeButton.classList.add("is-loading");
  activeButton.setAttribute("aria-busy", "true");
  activeButton.querySelector("span").textContent = payload.payment_method === "pix" ? "Gerando Pix…" : "Processando cartão…";
  document.getElementById("ttsCreditCheckoutDialog").dataset.paymentState = payload.payment_method === "pix" ? "creating-pix" : "processing-card";
  updateTtsCreditPaymentActions();
  setTtsCreditPaymentStatus(payload.payment_method === "pix" ? "Gerando os dados do Pix…" : "Enviando o pagamento para processamento…", "pending");
  try {
    const result = await apiFetch("/api/tts/credits/checkout", { method: "POST",
      headers: { "Content-Type": "application/json" }, body: JSON.stringify({ package_id: ttsCreditCheckoutPackage.id, ...payload }) });
    if (!result?.success || !result.payment?.id) throw new Error(result?.error || "Não foi possível iniciar o pagamento.");
    if (result.pix?.qr_code) {
      const qr = String(result.pix.qr_code);
      const image = String(result.pix.qr_code_base64 || "");
      document.getElementById("ttsPixCode").value = qr;
      document.getElementById("ttsPixQr").src = /^[A-Za-z0-9+/=]{100,200000}$/.test(image) ? `data:image/png;base64,${image}` : "";
      document.getElementById("ttsPixQr").hidden = !document.getElementById("ttsPixQr").src;
      const expiration = formatTtsPixExpiration(result.pix.date_of_expiration);
      document.getElementById("ttsPixExpiration").textContent = expiration;
      document.getElementById("ttsPixExpiration").hidden = !expiration;
      document.getElementById("ttsPixResult").hidden = false;
    }
    await handleTtsCreditPaymentStatus(result.payment.id, result.payment.status, result.settled, result.payment.status_detail);
  } catch (error) {
    setTtsCreditPaymentStatus(error?.message || "Não foi possível iniciar o pagamento. Confira sua conexão e tente novamente.", "error");
    document.getElementById("ttsCreditCheckoutDialog").dataset.paymentState = "connection-error";
  } finally {
    ttsCreditCheckoutSubmitting = false;
    activeButton.classList.remove("is-loading");
    activeButton.removeAttribute("aria-busy");
    activeButton.querySelector("span").textContent = payload.payment_method === "pix"
      ? (["rejected", "pix-expired"].includes(document.getElementById("ttsCreditCheckoutDialog").dataset.paymentState)
        ? `Gerar novo Pix de ${formatTtsCreditPrice()}`
        : document.getElementById("ttsPixResult").hidden ? `Gerar Pix de ${formatTtsCreditPrice()}` : "Pix gerado · aguardando pagamento")
      : `Pagar ${formatTtsCreditPrice()}`;
    updateTtsCreditPaymentActions();
  }
}

async function createTtsPixPayment() {
  const input = document.getElementById("ttsPixCpf");
  const cpf = input.value.replace(/\D/g, "");
  if (cpf.length !== 11) { input.setCustomValidity("Digite um CPF com 11 números."); input.reportValidity(); setTtsCreditPaymentStatus("Confira o CPF: ele precisa ter 11 números.", "error"); return; }
  input.setCustomValidity("");
  document.getElementById("ttsPixResult").hidden = true;
  await submitTtsCreditPayment({ payment_method: "pix", identification_type: "CPF", identification_number: cpf });
}

function maskTtsPixCpf(value) {
  const digits = String(value || "").replace(/\D/g, "").slice(0, 11);
  return digits.replace(/^(\d{3})(\d)/, "$1.$2").replace(/^(\d{3}\.\d{3})(\d)/, "$1.$2").replace(/(\.\d{3})(\d{1,2})$/, "$1-$2");
}
document.getElementById("ttsPixCpf")?.addEventListener("input", event => {
  event.currentTarget.value = maskTtsPixCpf(event.currentTarget.value);
  event.currentTarget.setCustomValidity("");
});
document.getElementById("ttsMpIdentificationNumber")?.addEventListener("input", event => {
  event.currentTarget.value = event.currentTarget.value.replace(/\D/g, "").slice(0, 14);
});

async function handleTtsCreditPaymentStatus(paymentId, paymentStatus, settled = false, paymentStatusDetail = "") {
  const normalized = String(paymentStatus || "pending");
  const expired = normalized === "expired" || (ttsCreditCheckoutPaymentMethod === "pix" && String(paymentStatusDetail).toLowerCase() === "expired");
  if (normalized === "approved" || settled) {
    ttsCreditCheckoutPaymentPending = false;
    ttsCreditCheckoutCompleted = true;
    document.getElementById("ttsCreditCheckoutDialog").dataset.paymentState = "approved";
    if (ttsCreditCheckoutPaymentMethod === "pix") {
      document.getElementById("ttsPixPaymentState").dataset.state = "success";
      document.getElementById("ttsPixPaymentStateText").textContent = "Pagamento aprovado";
    }
    setTtsCreditPaymentStatus("Pagamento aprovado. Seus TikCoins foram adicionados ao saldo.", "success");
    updateTtsCreditPaymentActions();
    await loadVoiceCredits();
    return;
  }
  if (["rejected", "cancelled", "expired", "refunded", "charged_back"].includes(normalized)) {
    ttsCreditCheckoutPaymentPending = false;
    document.getElementById("ttsCreditCheckoutDialog").dataset.paymentState = expired ? "pix-expired" : "rejected";
    if (ttsCreditCheckoutPaymentMethod === "pix") {
      document.getElementById("ttsPixPaymentState").dataset.state = "error";
      document.getElementById("ttsPixPaymentStateText").textContent = expired ? "Pix expirado" : "Pagamento não aprovado";
      document.getElementById("ttsPixCreate").querySelector("span").textContent = `Gerar novo Pix de ${formatTtsCreditPrice()}`;
    }
    setTtsCreditPaymentStatus(expired ? "Este Pix expirou. Você pode gerar outro para concluir a recarga." : "Pagamento recusado. Confira os dados ou tente outro meio de pagamento.", "error");
    updateTtsCreditPaymentActions();
    return;
  }
  ttsCreditCheckoutPaymentPending = true;
  document.getElementById("ttsCreditCheckoutDialog").dataset.paymentState = "awaiting-payment";
  if (ttsCreditCheckoutPaymentMethod === "pix") {
    document.getElementById("ttsPixPaymentState").dataset.state = "pending";
    document.getElementById("ttsPixPaymentStateText").textContent = "Aguardando pagamento";
  }
  setTtsCreditPaymentStatus("Pagamento criado. Aguardando a confirmação do Mercado Pago…", "pending");
  updateTtsCreditPaymentActions();
  if (ttsCreditPaymentPolls.has(String(paymentId))) return;
  const checkoutSession = ttsCreditCheckoutSession;
  let attempts = 0;
  const poll = setInterval(async () => {
    attempts++;
    try {
      const current = await apiFetch(`/api/tts/credits/payments/${encodeURIComponent(paymentId)}`);
      if (checkoutSession !== ttsCreditCheckoutSession) {
        if (current.status === "approved") { clearInterval(poll); ttsCreditPaymentPolls.delete(String(paymentId)); await loadVoiceCredits(); }
        else if (["rejected", "cancelled", "refunded", "charged_back", "expired"].includes(current.status)) { clearInterval(poll); ttsCreditPaymentPolls.delete(String(paymentId)); }
        else if (attempts >= 120) { clearInterval(poll); ttsCreditPaymentPolls.delete(String(paymentId)); }
        return;
      }
      const expiration = formatTtsPixExpiration(current.date_of_expiration);
      if (expiration) { document.getElementById("ttsPixExpiration").textContent = expiration; document.getElementById("ttsPixExpiration").hidden = false; }
      if (current.status === "approved") {
        clearInterval(poll); ttsCreditPaymentPolls.delete(String(paymentId));
        await handleTtsCreditPaymentStatus("", "approved", true);
      } else if (["rejected", "cancelled", "refunded", "charged_back"].includes(current.status)) {
        clearInterval(poll); ttsCreditPaymentPolls.delete(String(paymentId));
        await handleTtsCreditPaymentStatus("", current.status, false, current.status_detail);
      } else if (current.status === "expired") {
        clearInterval(poll); ttsCreditPaymentPolls.delete(String(paymentId));
        await handleTtsCreditPaymentStatus("", current.status, false, current.status_detail);
      } else if (attempts >= 120) {
        clearInterval(poll); ttsCreditPaymentPolls.delete(String(paymentId));
        setTtsCreditPaymentStatus("A confirmação ainda está pendente. Você pode fechar esta janela; o saldo será atualizado quando o Mercado Pago confirmar.", "pending");
      } else {
        ttsCreditCheckoutPaymentPending = true;
        document.getElementById("ttsCreditCheckoutDialog").dataset.paymentState = "awaiting-payment";
        if (ttsCreditCheckoutPaymentMethod === "pix") {
          document.getElementById("ttsPixPaymentState").dataset.state = "pending";
          document.getElementById("ttsPixPaymentStateText").textContent = "Aguardando pagamento";
        }
        setTtsCreditPaymentStatus("Aguardando confirmação do Mercado Pago…", "pending");
      }
    } catch {
      setTtsCreditPaymentStatus("Não foi possível consultar o pagamento agora. A verificação será tentada novamente.", "error");
      if (attempts >= 120) { clearInterval(poll); ttsCreditPaymentPolls.delete(String(paymentId)); }
    }
  }, 5000);
  ttsCreditPaymentPolls.set(String(paymentId), poll);
}

async function copyTtsPixCode() {
  try {
    await navigator.clipboard.writeText(document.getElementById("ttsPixCode").value);
    document.getElementById("ttsPixCopy").querySelector("span").textContent = "Código copiado";
    setTtsCreditPaymentStatus("Código Pix copiado.", "success");
  } catch { setTtsCreditPaymentStatus("Não foi possível copiar. Selecione o código Pix e copie manualmente.", "error"); }
}

document.getElementById("ttsCreditCheckoutDialog")?.addEventListener("close", () => {
  const cardForm = ttsCreditCardForm;
  ttsCreditCardForm = null; ttsCreditMp = null; ttsCreditCheckoutPackage = null;
  if (!cardForm?.unmount) return;
  ttsCreditCardUnmountPromise = new Promise(resolve => {
    let timer;
    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      ttsCreditCardUnmountResolve = null;
      resolve();
    };
    ttsCreditCardUnmountResolve = finish;
    timer = setTimeout(finish, 1000);
    try {
      const result = cardForm.unmount();
      if (result && typeof result.then === "function") result.then(finish, finish);
    } catch { finish(); }
  });
});

async function saveElevenChatVoice() {
  const select = document.getElementById("elevenChatVoice");
  const previousSelection = select.dataset.saved || "";
  const option = select.selectedOptions[0];
  const voice = option?.dataset.voiceId || "";
  const selectedModel = option?.dataset.modelId || "elevenlabs/eleven-v4-turbo";
  select.disabled = true;
  document.getElementById("elevenChatTest").disabled = true;
  try {
    const result = await apiFetch("/api/tts/elevenlabs", { method: "PUT",
      headers: { "Content-Type": "application/json" }, body: JSON.stringify({
        model_id: selectedModel, voice_id: voice }) });
    if (!result.success) throw new Error("Falha ao salvar.");
    select.dataset.saved = select.value;
    await loadElevenChatVoices();
  } catch {
    select.value = previousSelection;
    setElevenChatStatus("Não foi possível salvar a voz. Tente novamente.", "error");
  } finally {
    select.disabled = elevenChatVoices.length === 0;
    document.getElementById("elevenChatTest").disabled = !select.selectedOptions[0]?.dataset.voiceId;
  }
}

async function testElevenChatVoice() {
  const button = document.getElementById("elevenChatTest");
  button.disabled = true;
  try {
    const result = await apiFetch("/api/tts/elevenlabs/test", { method: "POST" });
    if (!result.success) throw new Error("Falha no teste.");
    setElevenChatStatus("Gerando prévia da voz. O áudio será reproduzido quando estiver pronto.", "info");
    setTimeout(loadVoiceCredits, 5000);
  } catch { setElevenChatStatus("Não foi possível reproduzir esta voz agora. Tente outra voz ou verifique seu saldo de TikCoins.", "error"); }
  finally { button.disabled = false; }
}
function setElevenChatStatus(message, state = "") {
  const status = document.getElementById("elevenChatStatus");
  if (!status) return;
  status.textContent = message;
  if (state) status.dataset.state = state;
  else delete status.dataset.state;
}
window.addEventListener("focus", () => {
  refreshTtsCreditBalance();
  if (document.getElementById("tab-credits")?.style.display !== "none") loadVoiceCredits();
});
