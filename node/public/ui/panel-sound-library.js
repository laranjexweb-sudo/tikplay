(() => {
  const listRoot = document.getElementById("soundAlertsList");
  if (!listRoot) return;

  let sounds = [];
  let categoriesData = [];
  let currentPage = 0;
  let totalPages = 1;
  let totalSounds = 0;
  let loading = false;
  let pendingLoad = null;
  let preview = null;
  let activeGift = "";
  let activeSlot = "normal";
  let query = "";
  let category = "Todas";
  const dialog = document.createElement("dialog");
  dialog.className = "tp-sound-library-dialog";
  dialog.setAttribute("aria-labelledby", "tpSoundLibraryTitle");
  dialog.innerHTML = `
    <form method="dialog" class="tp-sound-library-head">
      <div><span class="tp-sound-library-eyebrow">BIBLIOTECA TIKPLAY</span><h2 id="tpSoundLibraryTitle">Escolha um som</h2>
      <p data-library-target></p></div>
      <button class="tp-sound-library-close" value="cancel" aria-label="Fechar">×</button>
    </form>
    <div class="tp-sound-library-tools"><input type="search" class="control" data-library-search placeholder="Buscar som ou categoria…" aria-label="Buscar sons"></div>
    <div class="tp-sound-library-category-wrap"><span class="tp-sound-library-filter-label">Categorias</span><div class="tp-sound-library-categories" data-library-categories role="group" aria-label="Filtrar sons por categoria"></div></div>
    <p class="tp-sound-library-message" data-library-message role="status" aria-live="polite"></p>
    <div class="tp-sound-library-grid" data-library-grid></div>
    <button type="button" class="btn btn-dark tp-sound-library-more" data-library-more hidden>Carregar mais sons</button>`;
  document.body.append(dialog);

  const grid = dialog.querySelector("[data-library-grid]");
  const message = dialog.querySelector("[data-library-message]");
  const search = dialog.querySelector("[data-library-search]");
  const categories = dialog.querySelector("[data-library-categories]");

  function stopPreview() {
    if (preview) {
      preview.pause();
      preview.currentTime = 0;
      preview = null;
    }
    dialog.querySelectorAll("[data-preview]").forEach((button) => {
      button.textContent = "Ouvir prévia";
      button.setAttribute("aria-pressed", "false");
    });
  }

  async function loadSounds(page = 1, append = false) {
    if (loading) { pendingLoad = { page, append }; return; }
    loading = true;
    message.textContent = append ? "Carregando mais sons…" : "Buscando sons…";
    const params = new URLSearchParams({ page: String(page), page_size: "100" });
    if (query.trim()) params.set("search", query.trim());
    if (category !== "Todas") params.set("category", category);
    try {
      const data = await apiFetch("/api/sound-library?" + params.toString());
      if (!data?.success || !Array.isArray(data.sounds)) throw new Error("Não foi possível carregar a biblioteca.");
      sounds = append ? sounds.concat(data.sounds) : data.sounds;
      categoriesData = data.categories || [];
      currentPage = Number(data.page || page);
      totalPages = Number(data.pages || 1);
      totalSounds = Number(data.total || sounds.length);
      renderSounds();
    } catch (error) {
      message.textContent = error.message || "Não foi possível carregar a biblioteca.";
    } finally {
      loading = false;
      const more = dialog.querySelector("[data-library-more]");
      more.disabled = false;
      more.textContent = "Carregar mais sons (" + Math.max(0, totalSounds - sounds.length) + ")";
      if (pendingLoad) {
        const next = pendingLoad;
        pendingLoad = null;
        loadSounds(next.page, next.append);
      }
    }
  }

  function renderSounds() {
    renderCategories();
    grid.replaceChildren();
    if (!sounds.length) {
      message.textContent = "Nenhum som encontrado para essa busca.";
    } else {
      message.textContent = Number(sounds.length).toLocaleString("pt-BR") + " de " + Number(totalSounds).toLocaleString("pt-BR") + " sons disponíveis.";
    }
    for (const sound of sounds) {
      const card = document.createElement("article");
      card.className = "tp-sound-library-item";
      const copy = document.createElement("div");
      const title = document.createElement("strong");
      title.textContent = sound.name;
      const meta = document.createElement("span");
      meta.textContent = `${sound.category} · ${Number(sound.duration_seconds || 0).toFixed(1)} s`;
      meta.className = "tp-sound-library-item-meta";
      copy.append(title, meta);
      const actions = document.createElement("div");
      actions.className = "tp-sound-library-actions";
      const play = document.createElement("button");
      play.type = "button";
      play.className = "btn btn-dark btn-small";
      play.dataset.preview = "true";
      play.textContent = "Ouvir prévia";
      play.addEventListener("click", () => {
        if (preview?.src === new URL(sound.url, location.origin).href) return stopPreview();
        stopPreview();
        preview = new Audio(sound.url);
        const current = preview;
        current.addEventListener("ended", stopPreview, { once: true });
        current.addEventListener("error", () => { if (preview === current) { stopPreview(); message.textContent = "Não foi possível reproduzir este som."; } }, { once: true });
        current.play().then(() => {
          if (preview === current) { play.textContent = "Parar"; play.setAttribute("aria-pressed", "true"); }
        }).catch(() => { if (preview === current) { stopPreview(); message.textContent = "O navegador bloqueou a prévia. Tente novamente."; } });
      });
      const select = document.createElement("button");
      select.type = "button";
      select.className = "btn btn-primary btn-small";
      select.textContent = "Usar este som";
      select.addEventListener("click", () => saveSound(sound));
      actions.append(play, select);
      card.append(copy, actions);
      grid.append(card);
    }
    const more = dialog.querySelector("[data-library-more]");
    more.hidden = currentPage >= totalPages || totalSounds === 0;
    more.disabled = loading;
    more.textContent = loading ? "Carregando…" : "Carregar mais sons (" + Math.max(0, totalSounds - sounds.length) + ")";
  }

  function renderCategories() {
    const available = ["Todas", ...categoriesData.map((item) => item.category).filter(Boolean)];
    categories.replaceChildren();
    for (const value of available) {
      const count = value === "Todas" ? totalSounds : Number(categoriesData.find((item) => item.category === value)?.count || 0);
      const button = document.createElement("button");
      button.type = "button";
      button.className = "tp-sound-library-category";
      button.setAttribute("aria-pressed", String(category === value));
      const name = document.createElement("span"); name.textContent = value;
      const badge = document.createElement("span"); badge.className = "tp-sound-library-category-count"; badge.textContent = String(count);
      button.append(name, badge);
      button.addEventListener("click", () => { if (category === value) return; category = value; loadSounds(1); });
      categories.append(button);
    }
  }

  async function openPicker(gift, slot) {
    activeGift = String(gift || "").trim();
    activeSlot = slot === "combo" ? "combo" : "normal";
    if (!activeGift) {
      const status = document.getElementById("soundAlertMsg");
      if (status) status.textContent = "Selecione ou digite um presente antes de escolher o som.";
      document.getElementById("soundGiftInput")?.focus();
      return;
    }
    query = "";
    category = "Todas";
    search.value = "";
    dialog.querySelector("[data-library-target]").textContent = `${activeGift} · ${activeSlot === "combo" ? "áudio de combo" : "áudio normal"}`;
    message.textContent = "Carregando sons…";
    grid.replaceChildren();
    sounds = [];
    currentPage = 0;
    totalSounds = 0;
    if (!dialog.open) dialog.showModal();
    await loadSounds(1);
    search.focus();
  }

  async function saveSound(sound) {
    const buttons = grid.querySelectorAll("button");
    buttons.forEach((button) => { button.disabled = true; });
    message.textContent = "Salvando som…";
    try {
      const data = await apiFetch("/api/sound-alerts/library", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ gift: activeGift, slot: activeSlot, asset_id: sound.id }),
      });
      if (!data?.success) throw new Error(data?.error || "Não foi possível salvar o som.");
      stopPreview();
      if (!soundAlerts[activeGift]) soundAlerts[activeGift] = { normal: "", combo: "" };
      soundAlerts[activeGift][activeSlot] = data.url;
      renderSoundAlerts();
      const status = document.getElementById("soundAlertMsg");
      if (status) status.textContent = `${sound.name} associado a ${activeGift}.`;
      dialog.close();
    } catch (error) {
      message.textContent = error.message || "Não foi possível salvar o som.";
      buttons.forEach((button) => { button.disabled = false; });
    }
  }

  function addSlotButton(slot, gift, actions) {
    if (!actions || actions.querySelector(`[data-library-slot="${slot}"]`)) return;
    const button = document.createElement("button");
    button.type = "button";
    button.className = "btn btn-dark btn-small";
    button.dataset.librarySlot = slot;
    button.textContent = "Biblioteca";
    button.addEventListener("click", () => openPicker(gift, slot));
    actions.insertBefore(button, actions.firstChild);
  }

  function enhanceAlertRows() {
    listRoot.querySelectorAll(".slot").forEach((slotElement) => {
      const state = slotElement.querySelector("[id^='sndStatus_']");
      const actions = slotElement.querySelector(".slot-actions");
      if (!state || !actions) return;
      const match = state.id.match(/^sndStatus_(\d+)_(normal|combo)$/);
      if (!match) return;
      const gift = getSoundAlertGiftKeys()[Number(match[1])];
      if (!gift) return;
      addSlotButton(match[2], gift, actions);
      const configuredUrl = soundAlerts[gift]?.[match[2]];
      const asset = sounds?.find((sound) => sound.url === configuredUrl);
      if (asset) {
        state.textContent = `Biblioteca · ${asset.name}`;
        state.title = `Som da biblioteca TikPlay · ${asset.category}`;
      }
    });
  }

  let searchTimer;
  search.addEventListener("input", () => {
    query = search.value;
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => loadSounds(1), 220);
  });
  dialog.querySelector("[data-library-more]").addEventListener("click", () => loadSounds(currentPage + 1, true));
  dialog.addEventListener("close", stopPreview);
  dialog.addEventListener("click", (event) => { if (event.target === dialog) dialog.close(); });

  const addAlertArea = document.querySelector("#tab-alerts .add-alert > div:last-child");
  if (addAlertArea) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "btn btn-dark";
    button.textContent = "Escolher da biblioteca";
    button.addEventListener("click", () => {
      const input = document.getElementById("soundGiftInput");
      const typed = input?.value?.trim() || "";
      const resolved = input?.dataset.giftKey || (typed && typeof existingSoundAlertKey === "function" ? existingSoundAlertKey(typed) : "");
      openPicker(resolved, "normal");
    });
    addAlertArea.append(button);
  }

  new MutationObserver(enhanceAlertRows).observe(listRoot, { childList: true, subtree: true });
  enhanceAlertRows();
})();
