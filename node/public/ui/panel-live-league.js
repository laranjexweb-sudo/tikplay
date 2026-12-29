"use strict";

(() => {
  const GROUP_ACCENTS = { A: "#f6c36d", B: "#8ebcff", C: "#efa77d", D: "#c59a9e" };
  const row = document.querySelector("[data-live-league-row]");
  if (!row) return;
  const controls = row.querySelector("[data-live-league-controls]");
  const preview = row.querySelector("[data-live-league-preview]");
  const status = row.querySelector("[data-live-league-status]");
  const liveStatus = row.querySelector("[data-live-league-live-status]");
  const saveStatus = row.querySelector("[data-live-league-save-status]");
  const defaults = { league: "", fragments: 0, diamonds: 0, maintenance_threshold: null,
    fragment_threshold: null, style: "A", accent_color: "", scale: 100, x: 50, y: 16, opacity: 100,
    show_bar: true, show_goal: true, configured: false, source: "manual", updated_at: 0 };
  let settings = { ...defaults };
  let ready = false;
  let saveTimer = 0;
  let saveQueue = Promise.resolve();
  let revision = 0;
  let livePollTimer = 0;

  function readControls() {
    const result = { ...settings };
    for (const input of controls.querySelectorAll("[data-live-league-field]")) {
      const key = input.dataset.liveLeagueField;
      if (input.type === "checkbox") result[key] = input.checked;
      else if (input.type === "range") result[key] = Number(input.value);
      else if (input.type === "number") result[key] = input.value.trim() === "" ? null : Number(input.value);
      else if (key === "fragments") result[key] = Number(input.value);
      else result[key] = input.value;
    }
    return result;
  }

  function isComplete(value) {
    return Boolean(value.league && Number.isFinite(Number(value.maintenance_threshold))
      && Number.isFinite(Number(value.fragment_threshold))
      && Number(value.fragment_threshold) > Number(value.maintenance_threshold));
  }

  function paintPreview(value = readControls()) {
    if (!preview?.contentWindow) return;
    const league = value.league || "A2";
    const maintenance = Number.isFinite(Number(value.maintenance_threshold)) ? Number(value.maintenance_threshold) : 18000;
    const fragment = Number.isFinite(Number(value.fragment_threshold)) && Number(value.fragment_threshold) > maintenance
      ? Number(value.fragment_threshold) : Math.max(maintenance + 1, 40000);
    preview.contentWindow.postMessage({ type: "live-league-preview-settings", settings: {
      ...value,
      configured: true,
      league,
      maintenance_threshold: maintenance,
      fragment_threshold: fragment,
      fragments: Number(value.fragments) || 0,
      diamonds: Number(value.diamonds) || 0,
      source: "manual",
    } }, location.origin);
  }

  function paint() {
    for (const input of controls.querySelectorAll("[data-live-league-field]")) {
      const key = input.dataset.liveLeagueField;
      const value = settings[key];
      if (input.type === "checkbox") input.checked = value !== false;
      else if (input.type === "color") input.value = value || GROUP_ACCENTS[String(settings.league || "A")[0]] || GROUP_ACCENTS.A;
      else input.value = value == null ? "" : String(value);
      const output = controls.querySelector(`[data-live-league-output="${key}"]`);
      if (output) output.value = `${input.value || 0}%`;
    }
    paintPreview(settings);
  }

  function paintLiveState(state) {
    if (!liveStatus) return;
    if (!state || state.source !== "tiktoklive") {
      liveStatus.textContent = "Aguardando o TikTokLive enviar os dados da Liga LIVE nesta transmissão.";
      return;
    }
    const pieces = [];
    if (state.league) pieces.push(state.league);
    if (state.star_count != null) pieces.push(`${state.star_count} estrela(s)`);
    if (state.own_rank) pieces.push(`posição #${Number(state.own_rank).toLocaleString("pt-BR")}`);
    if (state.current_score != null) pieces.push(`pontuação TikTok ${Number(state.current_score).toLocaleString("pt-BR")}`);
    const age = Math.max(0, Date.now() - Number(state.updated_at || 0));
    if (age > 120_000) pieces.push("última atualização há mais de 2 min");
    liveStatus.textContent = `Dados recebidos do TikTokLive: ${pieces.join(" · ") || "liga atualizada"}.`;
  }

  async function refreshLiveState() {
    try {
      const data = await apiFetch("/api/live-league-overlay/settings");
      if (data?.success) paintLiveState(data.live_state);
    } catch { /* Uma falha transitória não interfere nos ajustes salvos. */ }
    livePollTimer = setTimeout(refreshLiveState, 10_000);
  }

  async function save() {
    const current = ++revision;
    const snapshot = readControls();
    if (!isComplete(snapshot)) {
      saveStatus.textContent = snapshot.league
        ? "Informe metas válidas, com a meta de fragmento acima da meta de manutenção."
        : "Selecione a divisão e informe as duas metas para salvar.";
      paintPreview(snapshot);
      return;
    }
    saveStatus.textContent = "Salvando…";
    saveQueue = saveQueue.catch(() => {}).then(async () => {
      try {
        const data = await apiFetch("/api/live-league-overlay/settings", {
          method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ settings: snapshot }),
        });
        if (!data?.success) throw new Error(data?.error || "Não foi possível salvar.");
        if (current === revision) {
          settings = { ...defaults, ...data.settings };
          paint();
          saveStatus.textContent = "Configuração manual salva e atualizada na sobreposição.";
        }
      } catch (error) {
        if (current === revision) saveStatus.textContent = error.message || "Não foi possível salvar.";
      }
    });
    return saveQueue;
  }

  function onInput(event) {
    if (event.target.dataset.liveLeagueField === "league" && !settings.accent_color) {
      const colorInput = controls.querySelector('[data-live-league-field="accent_color"]');
      if (colorInput) colorInput.value = GROUP_ACCENTS[String(event.target.value || "A")[0]] || GROUP_ACCENTS.A;
    }
    settings = { ...settings, ...readControls() };
    paintPreview(settings);
    const output = controls.querySelector(`[data-live-league-output="${event.target.dataset.liveLeagueField}"]`);
    if (output) output.value = `${event.target.value || 0}%`;
    if (!ready) return;
    clearTimeout(saveTimer);
    saveTimer = setTimeout(save, 500);
  }

  async function openOrCopy(copy) {
    const opened = copy ? null : window.open("about:blank", "_blank");
    status.textContent = "Preparando link permanente…";
    try {
      const url = await stableOverlayUrl("live-league");
      if (copy) {
        await navigator.clipboard.writeText(url);
        status.textContent = "Link permanente copiado para o OBS ou TikTok LIVE Studio.";
      } else if (opened) {
        opened.opener = null;
        opened.location.href = url;
        status.textContent = "Sobreposição aberta.";
      } else status.textContent = "Permita a nova janela ou copie o link permanente.";
    } catch (error) {
      opened?.close();
      status.textContent = error.message || "Não foi possível abrir o link.";
    }
  }

  controls.querySelectorAll("[data-live-league-field]").forEach(input => {
    input.addEventListener(input.type === "range" || input.type === "number" ? "input" : "change", onInput);
  });
  controls.querySelector("[data-live-league-reset]").addEventListener("click", async () => {
    clearTimeout(saveTimer);
    try {
      const data = await apiFetch("/api/live-league-overlay/settings", { method: "DELETE" });
      if (!data?.success) throw new Error(data?.error || "Não foi possível limpar a configuração.");
      settings = { ...defaults, ...data.settings };
      paint();
      saveStatus.textContent = "Configuração limpa. A fonte pública ficará oculta até preencher os dados.";
    } catch (error) { saveStatus.textContent = error.message || "Não foi possível limpar a configuração."; }
  });
  row.querySelector("[data-live-league-open]").addEventListener("click", () => openOrCopy(false));
  row.querySelector("[data-live-league-copy]").addEventListener("click", () => openOrCopy(true));
  preview?.addEventListener("load", () => paintPreview(settings));

  apiFetch("/api/live-league-overlay/settings").then(data => {
    if (!data?.success) throw new Error(data?.error || "Não foi possível carregar os ajustes.");
    settings = { ...defaults, ...(data.settings || {}) };
    ready = true;
    paint();
    paintLiveState(data.live_state);
    saveStatus.textContent = settings.configured
      ? "Configuração manual carregada para esta conta."
      : "Ainda não configurada. A prévia usa somente dados demonstrativos.";
    clearTimeout(livePollTimer);
    livePollTimer = setTimeout(refreshLiveState, 10_000);
  }).catch(error => {
    status.textContent = error.message || "Configuração da Liga LIVE indisponível.";
    saveStatus.textContent = "Não foi possível carregar os ajustes.";
  });
})();
