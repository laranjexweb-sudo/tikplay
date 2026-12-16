"use strict";

(() => {
  const panel = document.querySelector(".tp-likes-christmas-controls");
  if (!panel) return;
  const defaults = { enabled: true, snow_enabled: true, count: 4, size: 1, x: 4, y: 12, opacity: 1, snow_intensity: 72, gold_threshold: 1000, inactivity_seconds: 5 };
  const status = panel.querySelector("[data-likes-christmas-status]");
  const linkStatus = document.querySelector("[data-likes-christmas-link-status]");
  const preview = document.querySelector("[data-likes-christmas-preview]");
  let settings = { ...defaults };
  let saveTimer = 0;
  let saveRevision = 0;
  let saveQueue = Promise.resolve();

  function renderPreview() {
    preview?.contentWindow?.postMessage({ type: "likes-christmas-preview-config", settings }, location.origin);
    for (const output of panel.querySelectorAll("[data-likes-christmas-output]")) {
      const key = output.dataset.likesChristmasOutput;
      const value = settings[key];
      output.value = key === "snow_intensity" ? `${value} flocos`
        : key === "opacity" ? `${Math.round(value * 100)}%`
        : key === "size" ? `${Math.round(value * 100)}%`
          : `${value}%`;
      output.textContent = output.value;
    }
  }

  function paintInputs() {
    for (const input of panel.querySelectorAll("[data-likes-christmas-setting]")) {
      const key = input.dataset.likesChristmasSetting;
      input.value = String(key === "opacity" ? Math.round(settings[key] * 100) : settings[key]);
      if (input.type === "checkbox") input.checked = Boolean(settings[key]);
    }
    renderPreview();
  }

  function settingsErrorMessage(error) {
    const message = String(error?.message || "");
    if (/\b404\b/.test(message)) return "Reinicie o TikPlay local para ativar os ajustes.";
    return message || "Não foi possível carregar ou salvar as preferências.";
  }
  function readInputs() {
    const next = { ...settings };
    for (const input of panel.querySelectorAll("[data-likes-christmas-setting]")) {
      const key = input.dataset.likesChristmasSetting;
      next[key] = input.type === "checkbox" ? input.checked : Number(input.value);
      if (key === "opacity") next[key] /= 100;
    }
    settings = next;
    renderPreview();
  }

  function save() {
    const revision = ++saveRevision;
    const snapshot = { ...settings };
    status.textContent = "Salvando ajustes…";
    saveQueue = saveQueue.catch(() => {}).then(async () => {
      try {
        const result = await apiFetch("/api/likes-christmas/settings", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ settings: snapshot }),
        });
        if (!result?.success) throw new Error(result?.error || "Não foi possível salvar.");
        if (revision !== saveRevision) return;
        settings = { ...defaults, ...result.settings };
        paintInputs();
        status.textContent = "Preferências salvas e aplicadas à sobreposição.";
      } catch (error) {
        if (revision === saveRevision) status.textContent = settingsErrorMessage(error);
      }
    });
    return saveQueue;
  }

  function queueSave() {
    readInputs();
    status.textContent = "Alterações pendentes…";
    clearTimeout(saveTimer);
    saveTimer = setTimeout(save, 350);
  }

  async function load() {
    try {
      const result = await apiFetch("/api/likes-christmas/settings");
      settings = { ...defaults, ...(result.settings || {}) };
      paintInputs();
      status.textContent = "Ajustes carregados.";
    } catch (error) {
      paintInputs();
      status.textContent = settingsErrorMessage(error);
    }
  }

  async function openOverlay(copy) {
    const opened = copy ? null : window.open("about:blank", "_blank");
    linkStatus.textContent = "Preparando link permanente…";
    try {
      const url = await stableOverlayUrl("likes-christmas");
      if (copy) {
        await navigator.clipboard.writeText(url);
        linkStatus.textContent = "Link permanente copiado. Cole na fonte de navegador do OBS ou LIVE Studio.";
      } else if (opened) {
        opened.opener = null;
        opened.location.href = url;
        linkStatus.textContent = "Sobreposição aberta.";
      } else linkStatus.textContent = "Permita abrir a janela ou use Copiar link permanente / OBS.";
    } catch (error) {
      opened?.close();
      linkStatus.textContent = error.message || "Não foi possível abrir o link.";
    }
  }

  panel.querySelectorAll("[data-likes-christmas-setting]").forEach(input => {
    input.addEventListener(input.type === "range" ? "input" : "change", queueSave);
    if (input.type === "range") input.addEventListener("change", queueSave);
  });
  panel.querySelector("[data-likes-christmas-reset]")?.addEventListener("click", () => {
    settings = { ...defaults };
    paintInputs();
    clearTimeout(saveTimer);
    save();
  });
  document.querySelector("[data-likes-christmas-open]")?.addEventListener("click", () => openOverlay(false));
  document.querySelector("[data-likes-christmas-copy]")?.addEventListener("click", () => openOverlay(true));
  preview?.addEventListener("load", renderPreview);
  load();
})();
