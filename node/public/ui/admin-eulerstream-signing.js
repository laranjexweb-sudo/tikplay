async function saveTikTokSigningKey(clear = false) {
  const input = document.getElementById("eulerstreamGlobalKey");
  const status = document.getElementById("eulerstreamGlobalStatus");
  if (!clear && !input.value.trim()) {
    status.textContent = "Cole a API key antes de salvar.";
    input.focus();
    return;
  }

  const buttons = ["eulerstreamGlobalSave", "eulerstreamGlobalClear"]
    .map((id) => document.getElementById(id));
  buttons.forEach((button) => { button.disabled = true; });
  status.textContent = "Salvando configuração…";
  let resultMessage = "";
  try {
    const data = await apiFetch("/api/admin/integrations/eulerstream", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(clear ? { clear: true } : { api_key: input.value.trim() }),
    });
    if (!data.success) throw new Error(data.error || "Falha ao salvar a chave.");
    input.value = "";
    showAdminIntegrationState(data);
    resultMessage = clear
      ? "Chave removida. As próximas tentativas usarão o limite padrão."
      : data.daemon_command_sent
        ? "Chave salva e aplicada às próximas tentativas de conexão."
        : "Chave salva. O daemon a usará assim que estiver disponível.";
  } catch (error) {
    resultMessage = error.message || "Não foi possível salvar a chave.";
  } finally {
    buttons.forEach((button) => { button.disabled = false; });
    await loadAdminIntegrationState();
    status.textContent = resultMessage;
  }
}
