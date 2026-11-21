const crypto = require("crypto");

const EXPENSE_CATEGORIES = new Set([
  "APIs e serviços", "Hospedagem", "Infraestrutura", "Software", "Tarifas e impostos", "Marketing", "Outros",
]);
const MP_REPORT_COLUMNS = ["SOURCE_ID", "EXTERNAL_REFERENCE", "TRANSACTION_TYPE", "TRANSACTION_AMOUNT",
  "TRANSACTION_CURRENCY", "TRANSACTION_DATE", "DESCRIPTION", "SETTLEMENT_NET_AMOUNT",
  "SETTLEMENT_CURRENCY", "SETTLEMENT_DATE", "REAL_AMOUNT"];

function normalizeReportHeader(value) {
  return String(value || "").replace(/^\uFEFF/, "").normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .toUpperCase().replace(/[^A-Z0-9]+/g, "_").replace(/^_+|_+$/g, "");
}

function parseReportCsv(text) {
  const source = String(text || "").replace(/^\uFEFF/, "");
  const firstLine = source.split(/\r?\n/, 1)[0] || "";
  let semicolons = 0, commas = 0, quoted = false;
  for (let i = 0; i < firstLine.length; i++) {
    if (firstLine[i] === '"' && firstLine[i + 1] === '"' && quoted) { i++; continue; }
    if (firstLine[i] === '"') quoted = !quoted;
    else if (!quoted && firstLine[i] === ";") semicolons++;
    else if (!quoted && firstLine[i] === ",") commas++;
  }
  const delimiter = semicolons >= commas ? ";" : ",", rows = [];
  let row = [], cell = ""; quoted = false;
  for (let i = 0; i < source.length; i++) {
    const char = source[i];
    if (char === '"') {
      if (quoted && source[i + 1] === '"') { cell += '"'; i++; }
      else quoted = !quoted;
    } else if (!quoted && char === delimiter) { row.push(cell); cell = ""; }
    else if (!quoted && (char === "\n" || char === "\r")) {
      if (char === "\r" && source[i + 1] === "\n") i++;
      row.push(cell); cell = "";
      if (row.some(value => value.trim())) rows.push(row);
      row = [];
    } else cell += char;
  }
  if (cell.length || row.length) { row.push(cell); if (row.some(value => value.trim())) rows.push(row); }
  if (!rows.length) return { headers: [], rows: [] };
  const aliases = new Map([
    ["ID_DA_OPERACAO_NO_MERCADO_PAGO", "SOURCE_ID"], ["ID_DA_OPERACAO", "SOURCE_ID"],
    ["CODIGO_DE_REFERENCIA", "EXTERNAL_REFERENCE"], ["TIPO_DE_OPERACAO", "TRANSACTION_TYPE"],
    ["DESCRICAO", "DESCRIPTION"], ["DATA_DA_TRANSACAO", "TRANSACTION_DATE"],
    ["DATA_DA_LIBERACAO", "DATE"], ["VALOR_LIQUIDO_DA_OPERACAO_QUE_IMPACTOU_NO_DINHEIRO", "SETTLEMENT_NET_AMOUNT"],
    ["VALOR_LIQUIDO_DA_OPERACAO", "REAL_AMOUNT"], ["VALOR_DA_COMPRA", "TRANSACTION_AMOUNT"],
    ["MOEDA", "TRANSACTION_CURRENCY"], ["MOEDA_DA_LIQUIDACAO", "SETTLEMENT_CURRENCY"],
  ]);
  const headers = rows[0].map(value => { const key = normalizeReportHeader(value); return aliases.get(key) || key; });
  return { headers, rows: rows.slice(1).map(values => Object.fromEntries(headers.map((key, index) => [key, values[index] ?? ""]))) };
}

function reportMoneyCents(value) {
  if (value == null || value === "") return null;
  let text = String(value).trim().replace(/[\sR$]/gi, "");
  if (!text) return null;
  if (text.includes(",") && text.includes(".")) {
    if (text.lastIndexOf(",") > text.lastIndexOf(".")) text = text.replace(/\./g, "").replace(",", ".");
    else text = text.replace(/,/g, "");
  } else if (text.includes(",")) text = text.replace(",", ".");
  const amount = Number(text);
  return Number.isFinite(amount) ? Math.round(amount * 100) : null;
}

function reportDate(value) {
  const parsed = Date.parse(String(value || ""));
  if (!Number.isFinite(parsed)) return null;
  return new Date(parsed).toISOString().slice(0, 19).replace("T", " ");
}

function parseAccountMovement(row) {
  const description = String(row.DESCRIPTION || "").trim().slice(0, 160);
  const type = String(row.TRANSACTION_TYPE || "").trim().toLowerCase();
  const currency = String(row.SETTLEMENT_CURRENCY || row.TRANSACTION_CURRENCY || "BRL").toUpperCase().slice(0, 10);
  const descriptor = `${type} ${description}`.toLowerCase();
  const date = reportDate(row.DATE || row.SETTLEMENT_DATE || row.TRANSACTION_DATE);
  const amount = reportMoneyCents(row.SETTLEMENT_NET_AMOUNT) ?? reportMoneyCents(row.REAL_AMOUNT)
    ?? reportMoneyCents(row.TRANSACTION_AMOUNT);
  if (!date || amount == null) return null;
  let kind = "ignored", amountCents = amount;
  if (currency !== "BRL") return { sourceId: String(row.SOURCE_ID || "").trim().slice(0, 100),
    externalReference: String(row.EXTERNAL_REFERENCE || "").trim().slice(0, 255), transactionType: type.slice(0, 100),
    description, occurredAt: date, amountCents: amount, currency, kind };
  if (/asset_management_gain|rendimentos positivos/.test(descriptor)) { kind = "yield_gain"; amountCents = Math.abs(amount); }
  else if (/asset_management_loss|rendimentos negativos/.test(descriptor)) { kind = "yield_loss"; amountCents = -Math.abs(amount); }
  else if (/^(payout|withdrawal|withdrawal_cancel)$/.test(type) || /^(pre|pos)_payout_/.test(description.toLowerCase())) kind = "transfer";
  else if (amount < 0 && !/^(settlement|refund|chargeback|dispute|settlement_shipping|refund_shipping|chargeback_shipping|dispute_shipping|cashback)$/.test(type)
      && !/^(initial_available_balance|available_balance|total|release)$/.test(String(row.RECORD_TYPE || "").toLowerCase())) kind = "expense_candidate";
  return { sourceId: String(row.SOURCE_ID || "").trim().slice(0, 100), externalReference: String(row.EXTERNAL_REFERENCE || "").trim().slice(0, 255),
    transactionType: type.slice(0, 100), description, occurredAt: date, amountCents,
    currency, kind };
}

module.exports = function registerAdminFinance(app, { db, auth, log, mpFetch, mpConfigured }) {
  db.db.exec(`
    CREATE TABLE IF NOT EXISTS finance_suppliers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      category TEXT NOT NULL DEFAULT 'Outros',
      active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0,1)),
      created_by INTEGER,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS finance_expenses (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      description TEXT NOT NULL,
      category TEXT NOT NULL,
      supplier_id INTEGER REFERENCES finance_suppliers(id) ON DELETE SET NULL,
      amount_cents INTEGER NOT NULL CHECK(amount_cents > 0),
      due_date TEXT,
      status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','paid','cancelled')),
      paid_at TEXT,
      notes TEXT NOT NULL DEFAULT '',
      created_by INTEGER,
      updated_by INTEGER,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_finance_expenses_status_due ON finance_expenses(status,due_date,id DESC);
    CREATE INDEX IF NOT EXISTS idx_finance_expenses_paid_at ON finance_expenses(paid_at,id DESC);
    CREATE TABLE IF NOT EXISTS finance_audit_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      entity_type TEXT NOT NULL,
      entity_id INTEGER NOT NULL,
      action TEXT NOT NULL,
      actor_id INTEGER,
      before_json TEXT,
      after_json TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_finance_audit_entity ON finance_audit_log(entity_type,entity_id,id DESC);
    CREATE TABLE IF NOT EXISTS finance_mp_report_jobs (
      id TEXT PRIMARY KEY,
      begin_date TEXT NOT NULL,
      end_date TEXT NOT NULL,
      provider_begin_date TEXT NOT NULL DEFAULT '',
      provider_end_date TEXT NOT NULL DEFAULT '',
      requested_at TEXT NOT NULL,
      provider_report_id TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'processing' CHECK(status IN ('processing','completed','failed')),
      imported_count INTEGER NOT NULL DEFAULT 0,
      duplicate_count INTEGER NOT NULL DEFAULT 0,
      error_code TEXT NOT NULL DEFAULT '',
      created_by INTEGER,
      completed_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_finance_mp_jobs_period ON finance_mp_report_jobs(begin_date,end_date,status);
    CREATE TABLE IF NOT EXISTS finance_mp_movements (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      dedupe_key TEXT NOT NULL UNIQUE,
      source_id TEXT NOT NULL DEFAULT '',
      external_reference TEXT NOT NULL DEFAULT '',
      transaction_type TEXT NOT NULL DEFAULT '',
      description TEXT NOT NULL DEFAULT '',
      occurred_at TEXT NOT NULL,
      amount_cents INTEGER NOT NULL,
      currency TEXT NOT NULL DEFAULT 'BRL',
      movement_kind TEXT NOT NULL CHECK(movement_kind IN ('yield_gain','yield_loss','transfer','expense_candidate','ignored')),
      linked_expense_id INTEGER REFERENCES finance_expenses(id) ON DELETE SET NULL,
      report_job_id TEXT REFERENCES finance_mp_report_jobs(id),
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_finance_mp_movements_date ON finance_mp_movements(occurred_at DESC,id DESC);
    CREATE INDEX IF NOT EXISTS idx_finance_mp_movements_expense ON finance_mp_movements(linked_expense_id);
  `);
  const reportJobColumns = new Set(db.db.prepare("PRAGMA table_info(finance_mp_report_jobs)").all().map(column => column.name));
  if (!reportJobColumns.has("provider_begin_date"))
    db.db.exec("ALTER TABLE finance_mp_report_jobs ADD COLUMN provider_begin_date TEXT NOT NULL DEFAULT ''");
  if (!reportJobColumns.has("provider_end_date"))
    db.db.exec("ALTER TABLE finance_mp_report_jobs ADD COLUMN provider_end_date TEXT NOT NULL DEFAULT ''");
  const activeMpReportPolls = new Set();

  const audit = db.db.prepare(`INSERT INTO finance_audit_log(entity_type,entity_id,action,actor_id,before_json,after_json)
    VALUES(?,?,?,?,?,?)`);
  const logEvent = (req, event, message, details = {}) => {
    if (typeof log !== "function") return;
    log({ category: "billing", level: "info", event, message, trace_id: crypto.randomUUID(),
      details: { actor_id: Number(req.user.id), ...details } });
  };
  const reject = (req, event, code, message) => {
    if (typeof log !== "function") return;
    log({ category: "billing", level: "warning", event, code, trace_id: crypto.randomUUID(), message,
      details: { actor_id: Number(req.user.id), code } });
  };
  const safeExpense = row => row ? {
    ...row,
    amount_cents: Number(row.amount_cents),
    supplier_id: row.supplier_id == null ? null : Number(row.supplier_id),
  } : null;
  const validDate = value => {
    if (!value) return true;
    if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const date = new Date(`${value}T00:00:00Z`);
    return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
  };
  const ensureMpReportConfiguration = async () => {
    const current = await mpFetch("/v1/account/settlement_report/config");
    if (current?.status === 200 && current.data && typeof current.data === "object") {
      const config = current.data;
      const oldColumns = Array.isArray(config.columns) ? config.columns : [];
      const keys = new Set(oldColumns.map(column => typeof column === "string" ? column : column?.key).filter(Boolean));
      const missing = MP_REPORT_COLUMNS.filter(key => !keys.has(key));
      if (!missing.length) return { success: true, configured_now: false };
      const payload = {
        file_name_prefix: config.file_name_prefix || "tikplay-finance",
        show_fee_prevision: config.show_fee_prevision ?? false,
        show_chargeback_cancel: config.show_chargeback_cancel ?? true,
        coupon_detailed: config.coupon_detailed ?? true,
        include_withdraw: config.include_withdraw ?? true,
        shipping_detail: config.shipping_detail ?? true,
        refund_detailed: config.refund_detailed ?? true,
        display_timezone: config.display_timezone || "GMT-03",
        header_language: config.header_language || "pt",
        frequency: config.frequency || { hour: 0, type: "daily", value: 1 },
        columns: [...oldColumns, ...missing.map(key => ({ key }))],
      };
      const updated = await mpFetch("/v1/account/settlement_report/config", { method: "PUT", body: JSON.stringify(payload) });
      return updated?.status === 200 ? { success: true, configured_now: true }
        : { success: false, code: "REPORT_CONFIG_UPDATE_FAILED", status: updated?.status || 0 };
    }
    if (current?.status !== 404) return { success: false, code: "REPORT_CONFIG_LOOKUP_FAILED", status: current?.status || 0 };
    const created = await mpFetch("/v1/account/settlement_report/config", { method: "POST", body: JSON.stringify({
      file_name_prefix: "tikplay-finance", show_fee_prevision: false, show_chargeback_cancel: true,
      coupon_detailed: true, include_withdraw: true, shipping_detail: true, refund_detailed: true,
      display_timezone: "GMT-03", header_language: "pt", frequency: { hour: 0, type: "daily", value: 1 },
      columns: MP_REPORT_COLUMNS.map(key => ({ key })),
    }) });
    return [200, 201].includes(created?.status) ? { success: true, configured_now: true }
      : { success: false, code: "REPORT_CONFIG_CREATE_FAILED", status: created?.status || 0 };
  };
  const failMpJob = (job, code, message = "Não foi possível consultar o relatório do Mercado Pago.") => {
    db.db.prepare("UPDATE finance_mp_report_jobs SET status='failed',error_code=?,completed_at=CURRENT_TIMESTAMP WHERE id=? AND status='processing'")
      .run(code, job.id);
    log?.({ category: "error", level: "error", event: "finance.mp_report.failed", code,
      trace_id: crypto.randomUUID(), message, details: { job_id: job.id, provider_http_status: 0 } });
  };
  const importMpReport = (job, csv) => {
    const parsed = parseReportCsv(csv);
    const hasType = parsed.headers.includes("TRANSACTION_TYPE");
    const hasDescription = parsed.headers.includes("DESCRIPTION");
    const hasAmount = ["SETTLEMENT_NET_AMOUNT", "REAL_AMOUNT", "TRANSACTION_AMOUNT"].some(key => parsed.headers.includes(key));
    if (!hasType || !hasDescription || !hasAmount) throw new Error("REPORT_COLUMNS_MISSING");
    const insert = db.db.prepare(`INSERT OR IGNORE INTO finance_mp_movements
      (dedupe_key,source_id,external_reference,transaction_type,description,occurred_at,amount_cents,currency,movement_kind,report_job_id)
      VALUES(?,?,?,?,?,?,?,?,?,?)`);
    let imported = 0, duplicates = 0;
    const transaction = db.db.transaction(() => {
      for (const row of parsed.rows) {
        const movement = parseAccountMovement(row);
        if (!movement || !["yield_gain", "yield_loss", "transfer", "expense_candidate"].includes(movement.kind)) continue;
        const key = crypto.createHash("sha256").update([
          movement.sourceId, movement.externalReference, movement.transactionType, movement.occurredAt,
          movement.amountCents, movement.description,
        ].join("|")).digest("hex");
        const result = insert.run(key, movement.sourceId, movement.externalReference, movement.transactionType,
          movement.description, movement.occurredAt, movement.amountCents, movement.currency, movement.kind, job.id);
        if (result.changes) imported++; else duplicates++;
      }
      db.db.prepare(`UPDATE finance_mp_report_jobs SET status='completed',imported_count=?,duplicate_count=?,completed_at=CURRENT_TIMESTAMP WHERE id=?`)
        .run(imported, duplicates, job.id);
    });
    transaction.immediate();
    log?.({ category: "diagnostic", level: "info", event: "finance.mp_report.completed", trace_id: crypto.randomUUID(),
      message: "Relatório Dinheiro em conta importado para conciliação financeira.",
      details: { job_id: job.id, imported_count: imported, duplicate_count: duplicates } });
    return { imported, duplicates };
  };

  app.post("/api/admin/finance/mercadopago/reports", auth.requireAdmin, async (req, res) => {
    const begin = req.body?.begin_date, end = req.body?.end_date;
    const today = new Date().toISOString().slice(0, 10);
    const days = validDate(begin) && validDate(end) && begin && end && end <= today
      ? Math.floor((Date.parse(`${end}T00:00:00Z`) - Date.parse(`${begin}T00:00:00Z`)) / 86400000) + 1 : 0;
    if (!days || days < 1 || days > 60)
      return res.status(400).json({ success: false, error: "Informe um período válido de até 60 dias." });
    if (!(typeof mpConfigured === "function" ? mpConfigured() : mpConfigured) || typeof mpFetch !== "function")
      return res.status(503).json({ success: false, error: "Configure o Access Token do Mercado Pago em Integrações." });
    const existing = db.db.prepare(`SELECT id,status,imported_count,duplicate_count FROM finance_mp_report_jobs
      WHERE begin_date=? AND end_date=? AND status='processing' ORDER BY requested_at DESC LIMIT 1`).get(begin, end);
    if (existing) return res.json({ success: true, job: existing, reused: true });
    try {
      const config = await ensureMpReportConfiguration();
      if (!config.success) {
        log?.({ category: "error", level: "error", event: "finance.mp_report.failed", code: config.code,
          trace_id: crypto.randomUUID(), message: "Não foi possível preparar a configuração do relatório Mercado Pago.",
          details: { actor_id: Number(req.user.id), provider_http_status: config.status } });
        return res.status(502).json({ success: false, error: "Não foi possível preparar o relatório do Mercado Pago. Verifique a credencial e tente novamente." });
      }
      const requestedAt = new Date().toISOString();
      const providerBeginDate = new Date(`${begin}T03:00:00Z`).toISOString().replace(".000Z", "Z");
      const providerEndDate = new Date(Date.parse(`${end}T03:00:00Z`) + 86400000 - 1000).toISOString().replace(".000Z", "Z");
      const created = await mpFetch("/v1/account/settlement_report", { method: "POST", body: JSON.stringify({
        begin_date: providerBeginDate, end_date: providerEndDate,
      }) });
      if (![200, 202].includes(created?.status)) {
        const code = "REPORT_GENERATION_REJECTED";
        log?.({ category: "error", level: "error", event: "finance.mp_report.failed", code,
          trace_id: crypto.randomUUID(), message: "O Mercado Pago recusou a geração do relatório financeiro.",
          details: { actor_id: Number(req.user.id), provider_http_status: Number(created?.status || 0) } });
        return res.status(502).json({ success: false, error: "O Mercado Pago não aceitou gerar o relatório. Confira se o Access Token pertence à conta correta." });
      }
      const jobId = crypto.randomUUID(), providerReportId = String(created.data?.id || created.data?.report_id || created.data?.statement_id || "").slice(0, 80);
      db.db.prepare(`INSERT INTO finance_mp_report_jobs(id,begin_date,end_date,provider_begin_date,provider_end_date,requested_at,provider_report_id,created_by)
        VALUES(?,?,?,?,?,?,?,?)`).run(jobId, begin, end, providerBeginDate, providerEndDate, requestedAt, providerReportId, req.user.id);
      log?.({ category: "diagnostic", level: "info", event: "finance.mp_report.requested", trace_id: crypto.randomUUID(),
        message: "Solicitada a geração do relatório Dinheiro em conta.",
        details: { actor_id: Number(req.user.id), job_id: jobId, begin_date: begin, end_date: end, configured_now: config.configured_now } });
      res.status(202).set("Cache-Control", "no-store").json({ success: true,
        job: { id: jobId, status: "processing", begin_date: begin, end_date: end }, configured_now: config.configured_now });
    } catch {
      log?.({ category: "error", level: "error", event: "finance.mp_report.failed", code: "REPORT_REQUEST_FAILED",
        trace_id: crypto.randomUUID(), message: "Falha ao solicitar o relatório Dinheiro em conta.",
        details: { actor_id: Number(req.user.id), provider_http_status: 0 } });
      res.status(502).json({ success: false, error: "Não foi possível solicitar o relatório agora." });
    }
  });

  app.get("/api/admin/finance/mercadopago/reports/:id", auth.requireAdmin, async (req, res) => {
    const job = db.db.prepare("SELECT * FROM finance_mp_report_jobs WHERE id=?").get(String(req.params.id || ""));
    if (!job) return res.status(404).json({ success: false, error: "Relatório não encontrado." });
    if (job.status === "processing" && Date.now() - Date.parse(job.requested_at) > 30 * 60 * 1000) {
      failMpJob(job, "REPORT_GENERATION_TIMEOUT", "O Mercado Pago não disponibilizou o relatório dentro do prazo esperado.");
      job.status = "failed"; job.error_code = "REPORT_GENERATION_TIMEOUT";
    }
    if (job.status !== "processing" || activeMpReportPolls.has(job.id))
      return res.set("Cache-Control", "no-store").json({ success: true, job: { id: job.id, status: job.status,
        imported_count: job.imported_count, duplicate_count: job.duplicate_count, error_code: job.error_code } });
    activeMpReportPolls.add(job.id);
    try {
      const listed = await mpFetch("/v1/account/settlement_report/list");
      if (listed?.status !== 200) return res.json({ success: true, job: { id: job.id, status: "processing" } });
      const list = Array.isArray(listed.data) ? listed.data : Array.isArray(listed.data?.results) ? listed.data.results
        : Array.isArray(listed.data?.reports) ? listed.data.reports : Array.isArray(listed.data?.data) ? listed.data.data : [];
      const requestedMs = Date.parse(job.requested_at) - 90000;
      const report = list.find(item => {
        const idMatch = job.provider_report_id && String(item.id || "") === job.provider_report_id;
        const periodMatch = Date.parse(item.begin_date || "") === Date.parse(job.provider_begin_date || "")
          && Date.parse(item.end_date || "") === Date.parse(job.provider_end_date || "")
          && (!item.date_created || Date.parse(item.date_created) >= requestedMs);
        return (idMatch || periodMatch) && typeof item.file_name === "string" && item.file_name.length < 240;
      });
      if (!report) return res.set("Cache-Control", "no-store").json({ success: true, job: { id: job.id, status: "processing" } });
      const downloaded = await mpFetch(`/v1/account/settlement_report/${encodeURIComponent(report.file_name)}`);
      if (downloaded?.status !== 200 || typeof downloaded.data !== "string")
        return res.set("Cache-Control", "no-store").json({ success: true, job: { id: job.id, status: "processing" } });
      const result = importMpReport(job, downloaded.data);
      const completed = db.db.prepare("SELECT id,status,imported_count,duplicate_count FROM finance_mp_report_jobs WHERE id=?").get(job.id);
      res.set("Cache-Control", "no-store").json({ success: true, job: completed, imported: result.imported, duplicates: result.duplicates });
    } catch (error) {
      const code = String(error?.message || "") === "REPORT_COLUMNS_MISSING" ? "REPORT_COLUMNS_MISSING" : "REPORT_IMPORT_FAILED";
      failMpJob(job, code, code === "REPORT_COLUMNS_MISSING"
        ? "O relatório baixado não trouxe as colunas necessárias para conciliar rendimentos e saídas."
        : "Não foi possível interpretar o relatório Dinheiro em conta.");
      res.status(502).json({ success: false, error: code === "REPORT_COLUMNS_MISSING"
        ? "O relatório não contém as colunas necessárias. Refaça a sincronização para atualizar a configuração."
        : "Não foi possível importar o arquivo do relatório." });
    } finally { activeMpReportPolls.delete(job.id); }
  });

  app.get("/api/admin/finance/mercadopago/movements", auth.requireAdmin, (req, res) => {
    const rawLimit = Number(req.query?.limit || 50), rawOffset = Number(req.query?.offset || 0);
    const limit = Number.isSafeInteger(rawLimit) ? Math.max(1, Math.min(100, rawLimit)) : 50;
    const offset = Number.isSafeInteger(rawOffset) ? Math.max(0, Math.min(1000000, rawOffset)) : 0;
    const rows = db.db.prepare(`SELECT * FROM finance_mp_movements
      WHERE movement_kind IN ('yield_gain','yield_loss','transfer','expense_candidate')
      ORDER BY occurred_at DESC,id DESC LIMIT ? OFFSET ?`).all(limit, offset).map(row => {
        const matches = row.movement_kind === "expense_candidate" && !row.linked_expense_id
          ? db.db.prepare(`SELECT e.id,e.description,e.status,e.amount_cents FROM finance_expenses e
            WHERE e.amount_cents=? AND e.status IN ('pending','paid')
            AND NOT EXISTS (SELECT 1 FROM finance_mp_movements m WHERE m.linked_expense_id=e.id)
            ORDER BY CASE e.status WHEN 'pending' THEN 0 ELSE 1 END,e.paid_at DESC,e.id DESC LIMIT 25`)
            .all(Math.abs(row.amount_cents)) : [];
        return { ...row, id: Number(row.id), amount_cents: Number(row.amount_cents), matches };
      });
    const total = Number(db.db.prepare(`SELECT COUNT(*) AS count FROM finance_mp_movements
      WHERE movement_kind IN ('yield_gain','yield_loss','transfer','expense_candidate')`).get().count || 0);
    res.set("Cache-Control", "no-store").json({ success: true, rows, total, limit, offset, has_more: offset + rows.length < total });
  });

  app.post("/api/admin/finance/mercadopago/movements/:id/reconcile", auth.requireAdmin, (req, res) => {
    const movementId = Number(req.params.id), current = db.db.prepare("SELECT * FROM finance_mp_movements WHERE id=?").get(movementId);
    if (!Number.isSafeInteger(movementId) || !current || current.movement_kind !== "expense_candidate" || current.amount_cents >= 0)
      return res.status(404).json({ success: false, error: "Saída conciliável não encontrada." });
    if (current.linked_expense_id) return res.status(409).json({ success: false, error: "Esta saída já está vinculada a uma despesa." });
    const create = req.body?.create_expense === true;
    const expenseId = Number(req.body?.expense_id || 0);
    if (!create && (!Number.isSafeInteger(expenseId) || expenseId < 1))
      return res.status(400).json({ success: false, error: "Escolha uma despesa existente ou crie uma despesa paga." });
    const tx = db.db.transaction(() => {
      let expense;
      if (create) {
        const description = `Saída Mercado Pago ${current.source_id || current.id}`.slice(0, 180);
        const result = db.db.prepare(`INSERT INTO finance_expenses(description,category,amount_cents,status,paid_at,notes,created_by,updated_by)
          VALUES(?,'Outros',?,'paid',?,'Importada e conciliada do relatório Mercado Pago.',?,?)`)
          .run(description, Math.abs(current.amount_cents), current.occurred_at, req.user.id, req.user.id);
        expense = db.db.prepare("SELECT * FROM finance_expenses WHERE id=?").get(Number(result.lastInsertRowid));
        audit.run("expense", expense.id, "created_paid_from_mp_report", req.user.id, null, JSON.stringify(expense));
      } else {
        expense = db.db.prepare("SELECT * FROM finance_expenses WHERE id=?").get(expenseId);
        const linked = db.db.prepare("SELECT id FROM finance_mp_movements WHERE linked_expense_id=?").get(expenseId);
        if (!expense || expense.status === "cancelled" || Number(expense.amount_cents) !== Math.abs(current.amount_cents) || linked)
          throw new Error("EXPENSE_NOT_MATCHABLE");
        if (expense.status === "pending") {
          db.db.prepare("UPDATE finance_expenses SET status='paid',paid_at=?,updated_by=?,updated_at=CURRENT_TIMESTAMP WHERE id=?")
            .run(current.occurred_at, req.user.id, expenseId);
          const updated = db.db.prepare("SELECT * FROM finance_expenses WHERE id=?").get(expenseId);
          audit.run("expense", expenseId, "paid_by_mp_report", req.user.id, JSON.stringify(expense), JSON.stringify(updated));
          expense = updated;
        }
      }
      db.db.prepare("UPDATE finance_mp_movements SET linked_expense_id=? WHERE id=? AND linked_expense_id IS NULL")
        .run(expense.id, movementId);
      const after = db.db.prepare("SELECT * FROM finance_expenses WHERE id=?").get(expense.id);
      audit.run("mp_movement", movementId, create ? "expense_created_paid" : "expense_linked", req.user.id,
        JSON.stringify(current), JSON.stringify({ ...current, linked_expense_id: expense.id }));
      return { expense: after, created: create };
    });
    try {
      const result = tx.immediate();
      log?.({ category: "diagnostic", level: "info", event: "finance.mp_movement.reconciled",
        trace_id: crypto.randomUUID(), message: "Saída do relatório Mercado Pago conciliada com despesa.",
        details: { actor_id: Number(req.user.id), movement_id: movementId, expense_id: result.expense.id,
          amount_cents: Math.abs(current.amount_cents), action: result.created ? "created_paid" : "linked" } });
      res.json({ success: true, movement_id: movementId, expense: safeExpense(result.expense), created: result.created });
    } catch (error) {
      if (error?.message === "EXPENSE_NOT_MATCHABLE") {
        log?.({ category: "notice", level: "warning", event: "finance.mp_movement.reconcile_rejected",
          code: "EXPENSE_NOT_MATCHABLE", trace_id: crypto.randomUUID(),
          message: "Despesa não corresponde ao valor ou já foi conciliada.",
          details: { actor_id: Number(req.user.id), movement_id: movementId, code: "EXPENSE_NOT_MATCHABLE" } });
        return res.status(409).json({ success: false, error: "A despesa precisa ter o mesmo valor e ainda não pode estar conciliada." });
      }
      log?.({ category: "notice", level: "warning", event: "finance.mp_movement.reconcile_rejected",
        code: "RECONCILIATION_FAILED", trace_id: crypto.randomUUID(), message: "Conciliação da saída rejeitada.",
        details: { actor_id: Number(req.user.id), movement_id: movementId, code: "RECONCILIATION_FAILED" } });
      return res.status(409).json({ success: false, error: "Não foi possível conciliar esta saída." });
    }
  });

  app.get("/api/admin/finance/summary", auth.requireAdmin, (req, res) => {
    const range = String(req.query?.range || "30d");
    const days = { "7d": 7, "30d": 30, "90d": 90 };
    if (range !== "all" && !days[range]) return res.status(400).json({ success: false, error: "Período inválido." });
    const since = range === "all" ? null : `-${days[range]} days`;
    const purchasePeriod = since ? "AND datetime(l.created_at)>=datetime('now', ?)" : "";
    const expensePeriod = since ? "AND datetime(paid_at)>=datetime('now', ?)" : "";
    const income = db.db.prepare(`SELECT
      COALESCE(SUM(CASE WHEN l.kind='purchase' THEN p.price_cents ELSE 0 END),0) AS gross_cents,
      COALESCE(SUM(CASE WHEN l.kind='purchase_reversal' THEN p.price_cents ELSE 0 END),0) AS refunded_cents,
      COALESCE(SUM(CASE WHEN l.kind='purchase' THEN COALESCE(p.net_received_cents,p.price_cents) ELSE 0 END),0) AS received_cents,
      COALESCE(SUM(CASE WHEN l.kind='purchase' AND p.fee_cents IS NOT NULL THEN p.fee_cents ELSE 0 END),0) AS provider_fees_cents,
      SUM(CASE WHEN l.kind='purchase' AND p.provider_details_synced_at IS NULL THEN 1 ELSE 0 END) AS fee_data_pending_count,
      SUM(CASE WHEN l.kind='purchase' THEN 1 ELSE 0 END) AS paid_count,
      SUM(CASE WHEN l.kind='purchase_reversal' THEN 1 ELSE 0 END) AS refund_count
      FROM tts_credit_ledger l LEFT JOIN tts_credit_purchases p ON p.payment_id=l.reference_id
      WHERE l.kind IN ('purchase','purchase_reversal') ${purchasePeriod}`).get(...(since ? [since] : []));
    const expenses = db.db.prepare(`SELECT COALESCE(SUM(amount_cents),0) AS paid_cents,COUNT(*) AS paid_count
      FROM finance_expenses WHERE status='paid' ${expensePeriod}`).get(...(since ? [since] : []));
    const yieldPeriod = since ? "AND datetime(occurred_at)>=datetime('now', ?)" : "";
    const yields = db.db.prepare(`SELECT
      COALESCE(SUM(CASE WHEN movement_kind='yield_gain' THEN amount_cents ELSE 0 END),0) AS gain_cents,
      COALESCE(SUM(CASE WHEN movement_kind='yield_loss' THEN ABS(amount_cents) ELSE 0 END),0) AS loss_cents
      FROM finance_mp_movements WHERE movement_kind IN ('yield_gain','yield_loss') ${yieldPeriod}`).get(...(since ? [since] : []));
    const payables = db.db.prepare(`SELECT COALESCE(SUM(amount_cents),0) AS cents,COUNT(*) AS count
      FROM finance_expenses WHERE status='pending'`).get();
    const pendingPurchases = db.db.prepare(`SELECT COUNT(*) AS count FROM tts_credit_purchases WHERE status IN ('pending','in_process','authorized','in_mediation')`).get();
    const gross = Number(income.gross_cents || 0), refunds = Number(income.refunded_cents || 0),
      received = Number(income.received_cents || 0), providerFees = Number(income.provider_fees_cents || 0),
      feeDataPending = Number(income.fee_data_pending_count || 0), paidExpenses = Number(expenses.paid_cents || 0),
      yieldGain = Number(yields.gain_cents || 0), yieldLoss = Number(yields.loss_cents || 0);
    res.set("Cache-Control", "no-store").json({ success: true, range, summary: {
      recharge_gross_cents: gross, recharge_refunds_cents: refunds, recharge_provider_fees_cents: providerFees,
      recharge_fee_data_pending_count: feeDataPending, recharge_net_cents: received - refunds,
      recharge_count: Number(income.paid_count || 0), refund_count: Number(income.refund_count || 0),
      balance_yield_gain_cents: yieldGain, balance_yield_loss_cents: yieldLoss,
      balance_yield_net_cents: yieldGain - yieldLoss,
      paid_expenses_cents: paidExpenses, paid_expense_count: Number(expenses.paid_count || 0),
      operating_result_cents: received - refunds + yieldGain - yieldLoss - paidExpenses,
      payable_cents: Number(payables.cents || 0), payable_count: Number(payables.count || 0),
      pending_recharges: Number(pendingPurchases.count || 0),
    } });
  });

  app.get("/api/admin/finance/expenses", auth.requireAdmin, (req, res) => {
    const status = String(req.query?.status || "pending");
    if (!new Set(["all", "pending", "paid", "cancelled", "overdue"]).has(status))
      return res.status(400).json({ success: false, error: "Filtro de situação inválido." });
    const search = String(req.query?.search || "").trim().slice(0, 120);
    const rawLimit = Number(req.query?.limit || 50), rawOffset = Number(req.query?.offset || 0);
    const limit = Number.isSafeInteger(rawLimit) ? Math.max(1, Math.min(100, rawLimit)) : 50;
    const offset = Number.isSafeInteger(rawOffset) ? Math.max(0, Math.min(1000000, rawOffset)) : 0;
    const filters = [], params = [];
    if (status === "overdue") filters.push("e.status='pending' AND e.due_date < date('now','localtime')");
    else if (status !== "all") { filters.push("e.status=?"); params.push(status); }
    if (search) { filters.push("(lower(e.description) LIKE lower(?) OR lower(e.category) LIKE lower(?) OR lower(COALESCE(s.name,'')) LIKE lower(?))"); params.push(`%${search}%`, `%${search}%`, `%${search}%`); }
    const where = filters.length ? `WHERE ${filters.join(" AND ")}` : "";
    const total = Number(db.db.prepare(`SELECT COUNT(*) AS count FROM finance_expenses e LEFT JOIN finance_suppliers s ON s.id=e.supplier_id ${where}`).get(...params).count || 0);
    const rows = db.db.prepare(`SELECT e.*,s.name AS supplier_name,u.name AS created_by_name
      FROM finance_expenses e LEFT JOIN finance_suppliers s ON s.id=e.supplier_id
      LEFT JOIN users u ON u.id=e.created_by ${where}
      ORDER BY CASE e.status WHEN 'pending' THEN 0 WHEN 'paid' THEN 1 ELSE 2 END,
      COALESCE(e.due_date,e.paid_at,e.created_at) ASC,e.id DESC LIMIT ? OFFSET ?`)
      .all(...params, limit, offset).map(safeExpense);
    res.set("Cache-Control", "no-store").json({ success: true, rows, total, limit, offset, has_more: offset + rows.length < total });
  });

  app.post("/api/admin/finance/expenses", auth.requireAdmin, (req, res) => {
    const body = req.body || {};
    const description = typeof body.description === "string" ? body.description.trim() : "";
    const category = String(body.category || "");
    const amount = body.amount_cents;
    const supplierId = body.supplier_id == null || body.supplier_id === "" ? null : Number(body.supplier_id);
    const dueDate = body.due_date || null;
    const notes = typeof body.notes === "string" ? body.notes.trim() : "";
    const status = body.status === "paid" ? "paid" : "pending";
    if (description.length < 2 || description.length > 180 || !EXPENSE_CATEGORIES.has(category)
        || !Number.isSafeInteger(amount) || amount < 1 || amount > 100000000000
        || !validDate(dueDate) || notes.length > 2000
        || (supplierId != null && (!Number.isSafeInteger(supplierId) || !db.db.prepare("SELECT id FROM finance_suppliers WHERE id=? AND active=1").get(supplierId))))
      { reject(req, "finance.expense.create_rejected", "INVALID_EXPENSE", "Cadastro de despesa rejeitado por dados inválidos.");
        return res.status(400).json({ success: false, error: "Confira descrição, categoria, fornecedor, vencimento e valor da despesa." }); }
    const insert = db.db.prepare(`INSERT INTO finance_expenses(description,category,supplier_id,amount_cents,due_date,status,paid_at,notes,created_by,updated_by)
      VALUES(?,?,?,?,?,?,CASE WHEN ?='paid' THEN CURRENT_TIMESTAMP ELSE NULL END,?,?,?)`);
    const tx = db.db.transaction(() => {
      const result = insert.run(description, category, supplierId, amount, dueDate, status, status, notes, req.user.id, req.user.id);
      const id = Number(result.lastInsertRowid);
      const after = safeExpense(db.db.prepare("SELECT * FROM finance_expenses WHERE id=?").get(id));
      audit.run("expense", id, "created", req.user.id, null, JSON.stringify(after));
      return after;
    });
    try {
      const expense = tx.immediate();
      logEvent(req, "finance.expense.created", "Despesa financeira cadastrada.", { expense_id: expense.id, category, amount_cents: amount, status });
      res.status(201).json({ success: true, expense });
    } catch {
      res.status(500).json({ success: false, error: "Não foi possível registrar a despesa." });
    }
  });

  app.put("/api/admin/finance/expenses/:id", auth.requireAdmin, (req, res) => {
    const id = Number(req.params.id), current = db.db.prepare("SELECT * FROM finance_expenses WHERE id=?").get(id);
    if (!Number.isSafeInteger(id) || !current) return res.status(404).json({ success: false, error: "Despesa não encontrada." });
    const body = req.body || {};
    const nextStatus = body.status == null ? current.status : String(body.status);
    if (!new Set(["pending", "paid", "cancelled"]).has(nextStatus)
        || (current.status !== "pending" && nextStatus !== current.status))
      { reject(req, "finance.expense.update_rejected", "INVALID_STATUS_TRANSITION", "Alteração de situação rejeitada.");
        return res.status(409).json({ success: false, error: "Uma conta paga ou cancelada não pode voltar a ficar pendente." }); }
    const description = body.description == null ? current.description : String(body.description).trim();
    const category = body.category == null ? current.category : String(body.category);
    const amount = body.amount_cents == null ? Number(current.amount_cents) : body.amount_cents;
    const supplierId = body.supplier_id === undefined ? current.supplier_id : body.supplier_id == null || body.supplier_id === "" ? null : Number(body.supplier_id);
    const dueDate = body.due_date === undefined ? current.due_date : body.due_date || null;
    const notes = body.notes == null ? current.notes : String(body.notes).trim();
    if (description.length < 2 || description.length > 180 || !EXPENSE_CATEGORIES.has(category)
        || !Number.isSafeInteger(amount) || amount < 1 || amount > 100000000000 || !validDate(dueDate) || notes.length > 2000
        || (supplierId != null && (!Number.isSafeInteger(supplierId) || (() => {
          const supplier = db.db.prepare("SELECT id,active FROM finance_suppliers WHERE id=?").get(supplierId);
          return !supplier || (!Number(supplier.active) && Number(current.supplier_id) !== supplierId);
        })())))
      { reject(req, "finance.expense.update_rejected", "INVALID_EXPENSE", "Atualização de despesa rejeitada por dados inválidos.");
        return res.status(400).json({ success: false, error: "Confira os dados da despesa." }); }
    const tx = db.db.transaction(() => {
      db.db.prepare(`UPDATE finance_expenses SET description=?,category=?,supplier_id=?,amount_cents=?,due_date=?,status=?,
        paid_at=CASE WHEN ?='paid' THEN COALESCE(paid_at,CURRENT_TIMESTAMP) WHEN ?='pending' THEN NULL ELSE paid_at END,
        notes=?,updated_by=?,updated_at=CURRENT_TIMESTAMP WHERE id=?`)
        .run(description, category, supplierId, amount, dueDate, nextStatus, nextStatus, nextStatus, notes, req.user.id, id);
      const after = safeExpense(db.db.prepare("SELECT * FROM finance_expenses WHERE id=?").get(id));
      const action = current.status !== nextStatus ? nextStatus === "paid" ? "paid" : "cancelled" : "updated";
      audit.run("expense", id, action, req.user.id, JSON.stringify(safeExpense(current)), JSON.stringify(after));
      return { after, action };
    });
    try {
      const result = tx.immediate();
      logEvent(req, `finance.expense.${result.action}`, result.action === "paid" ? "Conta a pagar marcada como paga." : result.action === "cancelled" ? "Despesa cancelada." : "Despesa atualizada.",
        { expense_id: id, amount_cents: amount, category });
      res.json({ success: true, expense: result.after });
    } catch {
      res.status(500).json({ success: false, error: "Não foi possível atualizar a despesa." });
    }
  });

  app.get("/api/admin/finance/suppliers", auth.requireAdmin, (req, res) => {
    const rows = db.db.prepare(`SELECT s.*,COUNT(e.id) AS expense_count FROM finance_suppliers s
      LEFT JOIN finance_expenses e ON e.supplier_id=s.id WHERE (?=1 OR s.active=1)
      GROUP BY s.id ORDER BY s.active DESC,lower(s.name),s.id`).all(req.query?.all === "1" ? 1 : 0);
    res.set("Cache-Control", "no-store").json({ success: true, rows });
  });

  app.post("/api/admin/finance/suppliers", auth.requireAdmin, (req, res) => {
    const name = typeof req.body?.name === "string" ? req.body.name.trim() : "";
    const category = String(req.body?.category || "Outros");
    if (name.length < 2 || name.length > 120 || !EXPENSE_CATEGORIES.has(category))
      return res.status(400).json({ success: false, error: "Informe o nome e a categoria do fornecedor." });
    try {
      const result = db.db.prepare("INSERT INTO finance_suppliers(name,category,created_by) VALUES(?,?,?)").run(name, category, req.user.id);
      const id = Number(result.lastInsertRowid), after = db.db.prepare("SELECT * FROM finance_suppliers WHERE id=?").get(id);
      audit.run("supplier", id, "created", req.user.id, null, JSON.stringify(after));
      logEvent(req, "finance.supplier.created", "Fornecedor cadastrado.", { supplier_id: id, category });
      res.status(201).json({ success: true, supplier: after });
    } catch {
      res.status(500).json({ success: false, error: "Não foi possível cadastrar o fornecedor." });
    }
  });

  app.put("/api/admin/finance/suppliers/:id", auth.requireAdmin, (req, res) => {
    const id = Number(req.params.id), current = db.db.prepare("SELECT * FROM finance_suppliers WHERE id=?").get(id);
    if (!Number.isSafeInteger(id) || !current) return res.status(404).json({ success: false, error: "Fornecedor não encontrado." });
    const name = typeof req.body?.name === "string" ? req.body.name.trim() : current.name;
    const category = req.body?.category == null ? current.category : String(req.body.category);
    const active = req.body?.active == null ? Number(current.active) : req.body.active ? 1 : 0;
    if (name.length < 2 || name.length > 120 || !EXPENSE_CATEGORIES.has(category))
      return res.status(400).json({ success: false, error: "Confira o nome e a categoria do fornecedor." });
    const tx = db.db.transaction(() => {
      db.db.prepare("UPDATE finance_suppliers SET name=?,category=?,active=?,updated_at=CURRENT_TIMESTAMP WHERE id=?").run(name, category, active, id);
      const after = db.db.prepare("SELECT * FROM finance_suppliers WHERE id=?").get(id);
      audit.run("supplier", id, active ? "updated" : "archived", req.user.id, JSON.stringify(current), JSON.stringify(after));
      return after;
    });
    const supplier = tx.immediate();
    logEvent(req, active ? "finance.supplier.updated" : "finance.supplier.archived", active ? "Fornecedor atualizado." : "Fornecedor arquivado.", { supplier_id: id, category });
    res.json({ success: true, supplier });
  });
};
