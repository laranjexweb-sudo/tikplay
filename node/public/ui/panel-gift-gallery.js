"use strict";

const tpGiftGalleryPanel = document.querySelector("[data-gift-gallery]");
if (tpGiftGalleryPanel) {
  const tpGiftGalleryDefaults = {
    visual_theme: "orbita", display_mode: "normal", compact_rotation_seconds: 4, compact_scale: 85,
    compact_show_remaining: true, compact_show_progress: true,
    enabled: true, gifts_per_page: 5, rotation_seconds: 6.5, celebration_seconds: 3,
    finale_seconds: 5.1, show_names: true, show_meter: true, show_participant_photo: true,
    celebration_enabled: true, finale_enabled: true, particles_enabled: true,
    show_diamonds: false, hide_after_complete: false,
  };
  let tpGiftGallerySettings = { ...tpGiftGalleryDefaults };
  let tpGiftGallerySaving = false;
  let tpGiftGallerySaveTimer = 0;
  let tpGiftGallerySaveQueued = false;
  let tpGiftGalleryDirty = false;
  let tpGiftGalleryRevision = 0;

  function tpGiftGallerySetStatus(text, error = false) {
    const node = tpGiftGalleryPanel.querySelector("[data-gallery-status-message]");
    if (node) { node.textContent = text || ""; node.dataset.error = String(error); }
  }

  function tpGiftGalleryPaintSettings() {
    tpGiftGalleryPanel.querySelectorAll("[data-gallery-setting]").forEach((input) => {
      const key = input.dataset.gallerySetting;
      if (input.type === "checkbox") input.checked = Boolean(tpGiftGallerySettings[key]);
      else input.value = String(tpGiftGallerySettings[key] ?? tpGiftGalleryDefaults[key] ?? "");
    });
    const compact = tpGiftGallerySettings.display_mode === "compact";
    tpGiftGalleryPanel.querySelectorAll("[data-gallery-mode-choice]").forEach((button) => {
      button.setAttribute("aria-pressed", String(button.dataset.galleryModeChoice === tpGiftGallerySettings.display_mode));
    });
    tpGiftGalleryPanel.querySelectorAll("[data-gallery-mode-only]").forEach((control) => {
      control.hidden = control.dataset.galleryModeOnly !== tpGiftGallerySettings.display_mode;
    });
    const previewFrame = tpGiftGalleryPanel.querySelector("[data-gallery-preview-frame]");
    previewFrame?.classList.toggle("is-compact", compact);
    previewFrame?.classList.toggle("is-geek", !compact && tpGiftGallerySettings.visual_theme !== "orbita");
    const names = { orbita: "Órbita", geek_hud: "Geek HUD", geek_arcade: "Geek Arcade" };
    const preview = tpGiftGalleryPanel.querySelector("[data-gallery-preview-title]");
    if (preview) preview.textContent = `Galeria de Presentes · ${names[tpGiftGallerySettings.visual_theme] || "Órbita"} · ${compact ? "Compacto" : "Normal"}`;
    tpGiftGalleryPanel.querySelector("[data-gift-gallery-preview]")?.contentWindow?.postMessage({
      type: "gift_gallery_demo_config", settings: tpGiftGallerySettings,
    }, location.origin);
    const title = tpGiftGalleryPanel.querySelector("[data-gallery-theme-title]");
    if (title) title.textContent = `Ajustes · Galeria ${names[tpGiftGallerySettings.visual_theme] || "Órbita"}`;
    const scaleLabel = tpGiftGalleryPanel.querySelector('[data-gallery-setting-value="compact_scale"]');
    if (scaleLabel) scaleLabel.textContent = `${tpGiftGallerySettings.compact_scale || 85}%`;
  }

  function tpGiftGalleryReadSettings() {
    const next = { ...tpGiftGallerySettings };
    tpGiftGalleryPanel.querySelectorAll("[data-gallery-setting]").forEach((input) => {
      const key = input.dataset.gallerySetting;
      next[key] = input.type === "checkbox" ? input.checked
        : input.type === "number" || input.type === "range" ? Number(input.value) : input.value;
    });
    tpGiftGallerySettings = next;
    tpGiftGalleryDirty = true;
    tpGiftGalleryRevision += 1;
    tpGiftGalleryPaintSettings();
    tpGiftGalleryScheduleSave();
  }

  function tpGiftGalleryScheduleSave(delay = 750) {
    clearTimeout(tpGiftGallerySaveTimer);
    const status = tpGiftGalleryPanel.querySelector("[data-gallery-settings-status]");
    if (status && tpGiftGalleryDirty) status.textContent = "Salvamento automático agendado…";
    tpGiftGallerySaveTimer = setTimeout(() => tpGiftGallerySave(true), delay);
  }

  async function tpGiftGallerySave(automatic = false) {
    if (tpGiftGallerySaving) { tpGiftGallerySaveQueued = true; return; }
    clearTimeout(tpGiftGallerySaveTimer);
    if (!tpGiftGalleryDirty) return;
    tpGiftGallerySaving = true;
    const savedRevision = tpGiftGalleryRevision;
    const settingsToSave = { ...tpGiftGallerySettings };
    const status = tpGiftGalleryPanel.querySelector("[data-gallery-settings-status]");
    status.textContent = automatic ? "Salvando alterações automaticamente…" : "Salvando ajustes…";
    try {
      const result = await apiFetch("/api/gift-gallery/settings", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ settings: settingsToSave }),
      });
      if (savedRevision === tpGiftGalleryRevision) {
        tpGiftGallerySettings = { ...tpGiftGalleryDefaults, ...(result.settings || {}) };
        tpGiftGalleryDirty = false;
        tpGiftGalleryPaintSettings();
        status.textContent = automatic ? "Ajustes salvos automaticamente." : "Ajustes salvos e aplicados à sobreposição.";
      } else {
        status.textContent = "Há novas alterações. Salvando a versão mais recente…";
        tpGiftGallerySaveQueued = true;
      }
    } catch (error) {
      status.textContent = error?.message || "Não foi possível salvar os ajustes.";
    } finally {
      tpGiftGallerySaving = false;
      if (tpGiftGallerySaveQueued) {
        tpGiftGallerySaveQueued = false;
        tpGiftGalleryScheduleSave(150);
      }
    }
  }

  async function tpGiftGalleryLoad() {
    try {
      const data = await apiFetch("/api/gift-gallery");
      if (!tpGiftGalleryDirty && !tpGiftGallerySaving) {
        tpGiftGallerySettings = { ...tpGiftGalleryDefaults, ...(data.settings || {}) };
        tpGiftGalleryPaintSettings();
      }
    } catch (error) {
      tpGiftGallerySetStatus(error?.message || "Não foi possível carregar o estado da galeria.", true);
    }
  }

  async function tpGiftGalleryOpen(copy) {
    const tab = copy ? null : window.open("about:blank", "_blank");
    tpGiftGallerySetStatus("Preparando link permanente…");
    try {
      const url = await stableOverlayUrl("gift-gallery");
      if (copy) {
        await navigator.clipboard.writeText(url);
        tpGiftGallerySetStatus("Link permanente copiado. Cole na fonte de navegador do OBS ou LIVE Studio.");
      } else if (tab) {
        tab.opener = null; tab.location.href = url; tpGiftGallerySetStatus("Sobreposição aberta.");
      } else tpGiftGallerySetStatus("Permita abrir a janela para continuar.");
    } catch (error) {
      tab?.close(); tpGiftGallerySetStatus(error?.message || "Não foi possível abrir o link.", true);
    }
  }

  function tpGiftGallerySimulate(action) {
    const frame = tpGiftGalleryPanel.querySelector("[data-gift-gallery-preview]");
    frame?.contentWindow?.postMessage({ type: "gift_gallery_demo", action }, location.origin);
  }

  tpGiftGalleryPanel.querySelectorAll("[data-gallery-setting]").forEach((input) => {
    input.addEventListener("change", () => { tpGiftGalleryReadSettings(); });
    if (input.type === "number" || input.type === "range") input.addEventListener("input", () => { tpGiftGalleryReadSettings(); });
  });
  tpGiftGalleryPanel.querySelectorAll("[data-gallery-mode-choice]").forEach((button) => {
    button.addEventListener("click", () => {
      const input = tpGiftGalleryPanel.querySelector('[data-gallery-setting="display_mode"]');
      if (!input) return;
      input.value = button.dataset.galleryModeChoice === "compact" ? "compact" : "normal";
      tpGiftGalleryReadSettings();
    });
  });
  tpGiftGalleryPanel.querySelector("[data-gallery-save]")?.addEventListener("click", () => tpGiftGallerySave(false));
  tpGiftGalleryPanel.querySelector("[data-gallery-reset]")?.addEventListener("click", () => {
    tpGiftGallerySettings = { ...tpGiftGalleryDefaults };
    tpGiftGalleryDirty = true; tpGiftGalleryRevision += 1;
    tpGiftGalleryPaintSettings(); tpGiftGallerySave(false);
  });
  tpGiftGalleryPanel.querySelector("[data-gallery-open]")?.addEventListener("click", () => tpGiftGalleryOpen(false));
  tpGiftGalleryPanel.querySelector("[data-gallery-copy]")?.addEventListener("click", () => tpGiftGalleryOpen(true));
  tpGiftGalleryPanel.querySelector("[data-gallery-simulate]")?.addEventListener("click", () => tpGiftGallerySimulate("illuminate"));
  tpGiftGalleryPanel.querySelector("[data-gallery-simulate-complete]")?.addEventListener("click", () => tpGiftGallerySimulate("complete"));
  tpGiftGalleryPanel.querySelector("[data-gift-gallery-preview]")?.addEventListener("load", tpGiftGalleryPaintSettings);
  tpGiftGalleryLoad();
}
