function positiveInteger(value) {
  const number = Number(value);
  return Number.isSafeInteger(number) && number > 0 ? number : null;
}

function installShutdownSignalLogging({ processRef = process, processLog, shutdown, getRuntimeDetails = () => ({}) } = {}) {
  if (!processRef || typeof processRef.on !== "function" || typeof processRef.exit !== "function") {
    throw new TypeError("processRef inválido");
  }
  if (typeof processLog !== "function" || typeof shutdown !== "function") {
    throw new TypeError("processLog e shutdown são obrigatórios");
  }

  const handlers = new Map();
  for (const signal of ["SIGINT", "SIGTERM"]) {
    const handler = () => {
      let runtime = {};
      try {
        runtime = getRuntimeDetails() || {};
      } catch {
        runtime = {};
      }
      const uptime = Number(processRef.uptime?.());
      const details = {
        signal,
        pid: positiveInteger(processRef.pid),
        ppid: positiveInteger(processRef.ppid),
        uptime_ms: Number.isFinite(uptime) && uptime >= 0 ? Math.floor(uptime * 1000) : null,
        daemon_pid: positiveInteger(runtime.daemon_pid),
        active_live_sessions: Number.isSafeInteger(runtime.active_live_sessions)
          && runtime.active_live_sessions >= 0 ? runtime.active_live_sessions : null,
      };

      let finished = false;
      let flushTimeout;
      const finish = () => {
        if (finished) return;
        finished = true;
        if (flushTimeout) clearTimeout(flushTimeout);
        try {
          shutdown();
        } finally {
          processRef.exit();
        }
      };

      try {
        flushTimeout = setTimeout(finish, 500);
        processLog({
          category: "connection",
          level: "warning",
          event: "node.process.shutdown.signal_received",
          message: "Processo Node recebeu um sinal de encerramento.",
          source: "node",
          code: `NODE_${signal}_RECEIVED`,
          details,
        }, finish);
      } catch {
        // Falha no log operacional não deve impedir o encerramento existente.
        finish();
      }
    };
    handlers.set(signal, handler);
    processRef.on(signal, handler);
  }

  return () => {
    for (const [signal, handler] of handlers) processRef.removeListener?.(signal, handler);
    handlers.clear();
  };
}

module.exports = { installShutdownSignalLogging };
