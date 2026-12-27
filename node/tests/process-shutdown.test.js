const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { installShutdownSignalLogging } = require("../lib/process-shutdown");

for (const signal of ["SIGINT", "SIGTERM"]) {
  const processRef = new EventEmitter();
  processRef.pid = 410;
  processRef.ppid = 22;
  processRef.uptime = () => 12.3459;
  processRef.exit = () => { processRef.exited = true; };
  const events = [];
  const order = [];
  const remove = installShutdownSignalLogging({
    processRef,
    processLog: (event, onWritten) => { events.push(event); order.push("log"); onWritten(); },
    shutdown: () => order.push("shutdown"),
    getRuntimeDetails: () => ({ daemon_pid: 515, active_live_sessions: 2, tenant_id: 99 }),
  });

  processRef.emit(signal);
  assert.equal(events.length, 1);
  assert.equal(events[0].event, "node.process.shutdown.signal_received");
  assert.equal(events[0].category, "connection");
  assert.equal(events[0].level, "warning");
  assert.equal(events[0].code, `NODE_${signal}_RECEIVED`);
  assert.deepEqual(events[0].details, {
    signal, pid: 410, ppid: 22, uptime_ms: 12345, daemon_pid: 515, active_live_sessions: 2,
  });
  assert.deepEqual(order, ["log", "shutdown"]);
  assert.equal(processRef.exited, true);
  remove();
}

{
  const processRef = new EventEmitter();
  processRef.pid = 410;
  processRef.ppid = 22;
  processRef.uptime = () => 1;
  processRef.exit = () => { processRef.exited = true; };
  let shutdownCount = 0;
  installShutdownSignalLogging({
    processRef,
    processLog: () => { throw new Error("log output unavailable"); },
    shutdown: () => { shutdownCount += 1; },
  });
  processRef.emit("SIGINT");
  assert.equal(shutdownCount, 1);
  assert.equal(processRef.exited, true);
}

console.log("process-shutdown.test.js passou (SIGINT/SIGTERM e falha de log não bloqueia shutdown).");
