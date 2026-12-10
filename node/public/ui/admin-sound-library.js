(() => {
  const host = document.getElementById("adminSoundLibraryApp");
  if (!host) return;
  const state = { page: 1, pages: 1, items: [], categories: [], stats: [], busy: false, preview: null };
  const $ = (selector) => host.querySelector(selector);
  const esc = (value) => String(value == null ? "" : value).replace(/[&<>"']/g, (char) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[char]);
  const token = () => localStorage.getItem("token") || localStorage.getItem("auth_token") || localStorage.getItem("jwt") || "";
  const fmt = (value) => Number(value || 0).toLocaleString("pt-BR");
  const bytes = (value) => {
    const amount = Number(value || 0);
    return amount >= 1024 * 1024 ? (amount / 1024 / 1024).toFixed(1) + " MB" : amount >= 1024 ? (amount / 1024).toFixed(0) + " KB" : amount + " B";
  };
  const duration = (value) => (Number(value || 0) / 1000).toFixed(1).replace(".", ",") + " s";
  async function api(url, options) {
    const opts = options || {};
    const headers = { ...(opts.headers || {}), Authorization: "Bearer " + token() };
    if (opts.body && !(opts.body instanceof FormData)) headers["Content-Type"] = "application/json";
    const response = await fetch(url, { ...opts, headers });
    const data = await response.json().catch(() => ({ success: false, error: "Resposta inválida do servidor." }));
    if (response.status === 401) {
      localStorage.removeItem("token");
      localStorage.removeItem("auth_token");
      localStorage.removeItem("jwt");
      location.href = "/login";
      throw new Error("Sessão expirada.");
    }
    if (!response.ok || data.success === false) throw new Error(data.error || "Não foi possível concluir a operação.");
    return data;
  }
  host.innerHTML =
    '<header class="tp-admin-section-heading"><div><span class="tp-admin-sound-eyebrow">SONS · BIBLIOTECA GLOBAL</span><h2 id="adminSoundLibraryTitle">Gerenciar biblioteca</h2><p>Cadastre efeitos, mantenha os dados de licença e publique sons para os streamers.</p></div><button type="button" class="btn btn-nb btn-dark" data-refresh>Atualizar</button></header>' +
    '<p class="tp-admin-sound-notice" data-notice role="status" aria-live="polite"></p><div class="tp-admin-sound-stats" data-stats></div>' +
    '<section class="tp-admin-sound-panel"><header><div><h3>Catálogo de sons</h3><p>Arquivos enviados entram como rascunho e só ficam disponíveis após publicação.</p></div><button type="button" class="btn btn-nb btn-success" data-new>+ Adicionar som</button></header>' +
    '<form class="tp-admin-sound-editor" data-editor hidden enctype="multipart/form-data"><input type="hidden" name="id"><div class="tp-admin-sound-fields">' +
    '<label>Nome<input name="name" maxlength="100" required></label><label>Categoria<input name="category" maxlength="60" list="tpSoundCategories" required><datalist id="tpSoundCategories"></datalist></label>' +
    '<label>Etiquetas<input name="tags" maxlength="320" placeholder="celebração, vitória"></label><label>Origem / fonte<input name="source" maxlength="200"></label>' +
    '<label class="wide">Descrição<textarea name="description" maxlength="240" rows="2"></textarea></label><label>Licença<input name="license_name" maxlength="160" placeholder="Ex.: licença comercial"></label>' +
    '<label>Link da licença<input name="license_url" type="url" maxlength="500" placeholder="https://…"></label><label class="tp-admin-sound-checkbox"><input name="commercial_use" type="checkbox"> Tenho confirmação de uso comercial e redistribuição</label>' +
    '<label class="wide">Arquivo MP3 <input name="file" type="file" accept=".mp3,audio/mpeg" data-file><small>Até 8 MB e 30 segundos. Upload sempre inicia como rascunho.</small></label>' +
    '</div><div class="tp-admin-sound-actions"><button class="btn btn-nb btn-success">Salvar rascunho</button><button type="button" class="btn btn-nb btn-dark" data-cancel>Cancelar</button><span data-editor-status role="status"></span></div></form>' +
    '<div class="tp-admin-sound-filters"><label>Buscar<input data-filter="search" type="search" placeholder="Nome, categoria ou etiqueta"></label>' +
    '<label>Categoria<select data-filter="category"><option value="">Todas</option></select></label><label>Status<select data-filter="status"><option value="all">Todos</option><option value="draft">Rascunhos</option><option value="published">Publicados</option><option value="archived">Arquivados</option></select></label></div>' +
    '<div class="table-responsive"><table class="table align-middle tp-admin-table"><thead><tr><th>Som</th><th>Categoria</th><th>Duração / tamanho</th><th>Licença</th><th>Status</th><th>Atualizado</th><th>Ações</th></tr></thead><tbody data-rows><tr><td colspan="7">Carregando biblioteca…</td></tr></tbody></table></div>' +
    '<div class="tp-admin-sound-pagination"><button type="button" class="btn btn-nb btn-dark" data-prev>Anterior</button><span data-page></span><button type="button" class="btn btn-nb btn-dark" data-next>Próxima</button></div></section>';

  const notice = (text, error) => { const node = $("[data-notice]"); node.textContent = text || ""; node.classList.toggle("is-error", !!error); };
  const statusLabel = (value) => ({ draft: "Rascunho", published: "Publicado", archived: "Arquivado" }[value] || value);
  function renderStats() {
    const counts = { draft: 0, published: 0, archived: 0, bytes: 0 };
    for (const row of state.stats) { counts[row.status] = Number(row.count || 0); counts.bytes += Number(row.bytes || 0); }
    $("[data-stats]").innerHTML =
      '<article><small>Publicados</small><strong>' + fmt(counts.published) + '</strong></article>' +
      '<article><small>Rascunhos</small><strong>' + fmt(counts.draft) + '</strong></article>' +
      '<article><small>Arquivados</small><strong>' + fmt(counts.archived) + '</strong></article>' +
      '<article><small>Armazenamento</small><strong>' + bytes(counts.bytes) + '</strong></article>';
  }
  function renderCategories() {
    const values = state.categories.map((item) => item.category);
    const category = $("[data-filter=category]");
    const selected = category.value;
    category.innerHTML = '<option value="">Todas</option>' + values.map((value) => '<option value="' + esc(value) + '">' + esc(value) + '</option>').join("");
    category.value = values.includes(selected) ? selected : "";
    $("#tpSoundCategories").innerHTML = values.map((value) => '<option value="' + esc(value) + '"></option>').join("");
  }
  function renderRows(data) {
    state.items = data.items || [];
    state.page = Number(data.page || 1);
    state.pages = Number(data.pages || 1);
    state.categories = data.categories || [];
    state.stats = data.stats || [];
    renderStats();
    renderCategories();
    $("[data-page]").textContent = "Página " + state.page + " de " + state.pages + " · " + fmt(data.total) + " sons";
    $("[data-prev]").disabled = state.page <= 1;
    $("[data-next]").disabled = state.page >= state.pages;
    $("[data-rows]").innerHTML = state.items.length ? state.items.map((item, index) => {
      const preview = item.audio_url ? '<audio controls preload="none" src="' + esc(item.audio_url) + '" aria-label="Prévia de ' + esc(item.name) + '"></audio>' : "";
      const date = item.updated_at ? new Date(Number(item.updated_at)).toLocaleDateString("pt-BR") : "—";
      const license = item.license_name ? esc(item.license_name) + (item.commercial_use ? " · comercial" : " · sem confirmação") : "Pendente";
      const publish = item.status === "published" ? "" : '<button type="button" class="btn btn-nb btn-success" data-publish="' + index + '" ' + ((!item.license_name || !item.commercial_use) ? 'title="Informe licença e uso comercial antes de publicar"' : "") + '>Publicar</button>';
      const archive = item.status === "archived" ? "" : '<button type="button" class="btn btn-nb btn-danger" data-archive="' + index + '">Arquivar</button>';
      return '<tr><td><strong>' + esc(item.name) + '</strong><div class="tp-admin-sound-preview">' + preview + '</div><small>' + esc((item.tags || []).join(", ")) + '</small></td>' +
        '<td>' + esc(item.category) + '</td><td>' + duration(item.duration_ms) + '<small>' + bytes(item.size_bytes) + '</small></td><td>' + license + '</td>' +
        '<td><span class="tp-admin-sound-status ' + esc(item.status) + '">' + esc(statusLabel(item.status)) + '</span></td><td>' + date + '</td>' +
        '<td><div class="tp-admin-sound-row-actions"><button type="button" class="btn btn-nb btn-dark" data-edit="' + index + '">Editar</button>' + publish + archive + '</div></td></tr>';
    }).join("") : '<tr><td colspan="7">Nenhum som corresponde aos filtros.</td></tr>';
  }
  async function load(page) {
    if (state.busy) return;
    state.busy = true;
    const params = new URLSearchParams({ page: String(page || state.page), page_size: "25" });
    for (const key of ["search", "category", "status"]) { const value = $("[data-filter=" + key + "]").value.trim(); if (value) params.set(key, value); }
    try { renderRows(await api("/api/admin/sound-library?" + params.toString())); }
    catch (error) { notice(error.message, true); $("[data-rows]").innerHTML = '<tr><td colspan="7">' + esc(error.message) + '</td></tr>'; }
    finally { state.busy = false; }
  }
  function openEditor(item) {
    const form = $("[data-editor]");
    form.reset();
    form.hidden = false;
    form.elements.id.value = item ? item.id : "";
    if (item) {
      for (const key of ["name", "category", "source", "description", "license_name", "license_url"]) form.elements[key].value = item[key] || "";
      form.elements.tags.value = (item.tags || []).join(", ");
      form.elements.commercial_use.checked = !!item.commercial_use;
      form.elements.file.required = false;
      $("[data-editor-status]").textContent = "Status atual: " + statusLabel(item.status) + ". Para substituir o áudio, selecione um novo MP3.";
    } else {
      form.elements.file.required = true;
      $("[data-editor-status]").textContent = "O som será salvo como rascunho.";
    }
    form.scrollIntoView({ behavior: "smooth", block: "center" });
  }
  function stopPreview() { if (state.preview) { state.preview.pause(); state.preview.currentTime = 0; state.preview = null; } }
  host.addEventListener("submit", async (event) => {
    if (!event.target.matches("[data-editor]")) return;
    event.preventDefault();
    const form = event.target;
    const id = form.elements.id.value;
    const payload = {
      name: form.elements.name.value, category: form.elements.category.value,
      tags: form.elements.tags.value, source: form.elements.source.value,
      description: form.elements.description.value, license_name: form.elements.license_name.value,
      license_url: form.elements.license_url.value, commercial_use: form.elements.commercial_use.checked,
    };
    try {
      const file = form.elements.file.files[0];
      if (!id) {
        const body = new FormData();
        for (const [key, value] of Object.entries(payload)) body.append(key, typeof value === "boolean" ? String(value) : value);
        body.append("file", file);
        await api("/api/admin/sound-library", { method: "POST", body });
        notice("Rascunho criado. Revise os dados e publique quando a licença comercial estiver confirmada.");
      } else {
        await api("/api/admin/sound-library/" + encodeURIComponent(id), { method: "PUT", body: JSON.stringify(payload) });
        if (file) { const body = new FormData(); body.append("file", file); await api("/api/admin/sound-library/" + encodeURIComponent(id) + "/audio", { method: "POST", body }); }
        notice("Som atualizado. O identificador e os vínculos existentes foram preservados.");
      }
      form.hidden = true;
      await load(state.page);
    } catch (error) { notice(error.message, true); }
  });
  host.addEventListener("click", async (event) => {
    const button = event.target.closest("button");
    if (!button) return;
    try {
      if (button.matches("[data-refresh]")) await load(state.page);
      else if (button.matches("[data-new]")) openEditor(null);
      else if (button.matches("[data-cancel]")) $("[data-editor]").hidden = true;
      else if (button.matches("[data-prev]")) await load(state.page - 1);
      else if (button.matches("[data-next]")) await load(state.page + 1);
      else if (button.matches("[data-edit]")) openEditor(state.items[Number(button.dataset.edit)]);
      else if (button.matches("[data-publish]")) {
        const item = state.items[Number(button.dataset.publish)];
        if (!item.license_name || !item.commercial_use) { notice("Preencha a licença e confirme uso comercial antes de publicar.", true); openEditor(item); return; }
        await api("/api/admin/sound-library/" + encodeURIComponent(item.id) + "/publish", { method: "POST", body: "{}" });
        notice("Som publicado para os streamers."); await load(state.page);
      } else if (button.matches("[data-archive]")) {
        const item = state.items[Number(button.dataset.archive)];
        const refs = await api("/api/admin/sound-library/" + encodeURIComponent(item.id) + "/references");
        const count = (refs.references || []).length;
        const message = count ? "Este som está associado a " + count + " configuração(ões). Arquivar remove da seleção nova, mas os vínculos continuarão tocando. Continuar?" : "Arquivar este som?";
        if (!confirm(message)) return;
        await api("/api/admin/sound-library/" + encodeURIComponent(item.id) + "/archive", { method: "POST", body: "{}" });
        notice("Som arquivado. As configurações existentes foram preservadas."); await load(state.page);
      }
    } catch (error) { notice(error.message, true); }
  });
  let searchTimer;
  host.addEventListener("input", (event) => {
    if (event.target.matches('[data-filter="search"]')) { clearTimeout(searchTimer); searchTimer = setTimeout(() => load(1), 250); }
  });
  host.addEventListener("change", (event) => {
    if (event.target.matches('[data-filter="category"],[data-filter="status"]')) load(1);
  });
  host.addEventListener("play", (event) => { if (event.target.matches("audio")) { stopPreview(); state.preview = event.target; } }, true);
  host.addEventListener("pause", (event) => { if (state.preview === event.target) state.preview = null; }, true);
  window.addEventListener("hashchange", () => { if (location.hash === "#adminSoundLibrary") load(1); });
  if (location.hash === "#adminSoundLibrary") load(1);
})();
