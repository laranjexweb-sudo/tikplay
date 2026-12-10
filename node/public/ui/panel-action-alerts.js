function actionAlertStatus(message) {
  const status = document.getElementById("actionSoundAlertMsg");
  if (status) status.textContent = message;
}

function handleActionAlertPlayback(action, event, config) {
  const url = config?.url || "";
  if (action !== "gifter_join") {
    if (url) enqueueSoundEffects([url]);
    return;
  }

  const gifter = Math.max(0, Number(event?.gifter_level) || 0);
  const community = Math.max(0, Number(event?.fan_club_level) || 0);
  const minimum = Math.max(1, Number(config?.minLevel) || 30);
  const displayName = String(event?.nickname || event?.user || "Participante");
  const sourceLabels = { event: "evento de entrada", live: "relatório desta live", global: "nível salvo", mixed: "níveis combinados", missing: "nível não identificado", missing_user_id: "ID não recebido" };
  const source = sourceLabels[event?.level_source] || "evento de entrada";
  const summary = `${displayName}: presenteador ${gifter}, comunidade ${community} (mínimo ${minimum}; ${source}).`;

  if (!url) {
    actionAlertStatus(`Entrada especial recebida. ${summary} Não há áudio configurado.`);
    return;
  }
  if (Math.max(gifter, community) < minimum) {
    actionAlertStatus(`Entrada recebida, sem tocar. ${summary}`);
    return;
  }

  actionAlertStatus(`Entrada especial elegível; áudio na fila. ${summary}`);
  enqueueSoundEffects([url]);
}

function actionAlertPlaybackStarted(url) {
  if (url && url === actionSoundAlerts.gifter_join) {
    actionAlertStatus("Áudio de entrada especial está tocando.");
  }
}

function actionAlertPlaybackFinished(url, failed) {
  if (!url || url !== actionSoundAlerts.gifter_join) return;
  if (failed) actionAlertStatus("O alerta de entrada chegou ao painel, mas o navegador falhou ao reproduzir o áudio.");
  else actionAlertStatus("Alerta de entrada especial reproduzido.");
}
