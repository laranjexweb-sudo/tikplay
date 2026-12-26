const { verifyMercadoPagoWebhookSignature, parseSignatureHeader } = require("../lib/mercadopago-webhook-signature");

module.exports = function registerBillingRoutes(app, {
  db,
  auth,
  mpFetch,
  mpAccessToken,
  mpWebhookSecret,
  checkoutConfig,
  ttsCreditRoutes,
  processLog,
}) {
  const PLANS = {
    free: { code: "free", name: "Free", price_cents: 0, period: "none", description: "Conta gratuita com recursos basicos" },
    pro_mensal: { code: "pro_mensal", name: "Pro Mensal", price_cents: 2990, period: "monthly", description: "Pro por R$ 29,90/mes" },
    pro_anual: { code: "pro_anual", name: "Pro Anual", price_cents: 29990, period: "yearly", description: "Pro por R$ 299,90/ano (desconto)" },
  };

  app.get("/api/plans", (req, res) => {
    res.json({ success: true, plans: Object.values(PLANS).map(({ price_cents, ...p }) => ({ ...p, price: (price_cents / 100).toFixed(2) })) });
  });

  app.get("/api/billing", auth.requireAuth, (req, res) => {
    const u = db.getUserById(req.user.id);
    res.json({
      success: true,
      plan: u.plan,
      subscription_status: u.subscription_status,
      plan_expires_at: u.plan_expires_at || null,
      plans: Object.values(PLANS).map(({ price_cents, ...p }) => ({ ...p, price: (price_cents / 100).toFixed(2) })),
    });
  });

  app.post("/api/billing/checkout", auth.requireAuth, async (req, res) => {
    const plan = PLANS[req.body && req.body.plan];
    if (!plan || plan.code === "free") return res.json({ success: false, error: "Plano invalido" });
    if (!mpAccessToken()) return res.json({ success: false, error: "Pagamento nao configurado (MP_ACCESS_TOKEN)" });
    const u = db.getUserById(req.user.id);
    const frequency = plan.period === "yearly" ? 12 : 1;
    const payload = {
      reason: `Assinatura Contexto - ${plan.name}`,
      external_reference: String(u.id),
      payer_email: u.email,
      auto_recurring: {
        frequency,
        frequency_type: "months",
        transaction_amount: plan.price_cents / 100,
        currency_id: "BRL",
      },
      back_url: `${checkoutConfig.read().publicBaseUrl}/painel`,
      notification_url: `${checkoutConfig.read().publicBaseUrl}/api/webhooks/mercadopago`,
      status: "pending",
    };
    try {
      const r = await mpFetch("/preapproval", { method: "POST", body: JSON.stringify(payload) });
      if (![200, 201].includes(r.status)) {
        return res.json({ success: false, error: `Mercado Pago: ${r.data && (r.data.message || r.data.error) || r.status}` });
      }
      db.updateUser(u.id, { subscription_id: r.data.id, subscription_status: "pending", plan });
      res.json({ success: true, checkout_url: r.data.init_point, preapproval_id: r.data.id });
    } catch (e) {
      res.json({ success: false, error: e.message });
    }
  });

  app.post("/api/webhooks/mercadopago", async (req, res) => {
    const body = req.body || {};
    const queryDataId = req.query["data.id"] || req.query.id || "";
    const dataId = queryDataId || (body.data && body.data.id);

    // Validação opcional de assinatura (se MP_WEBHOOK_SECRET estiver configurado)
    const webhookSecret = mpWebhookSecret();
    if (webhookSecret) {
      try {
        const sigHeader = req.headers["x-signature"] || "";
        const reqId = req.headers["x-request-id"] || "";
        const ok = Boolean(queryDataId) && verifyMercadoPagoWebhookSignature({ signature: sigHeader, requestId: reqId,
          dataId: queryDataId, secret: webhookSecret });
        if (!ok) {
          const signatureParts = parseSignatureHeader(sigHeader);
          processLog({ category: "error", level: "warning", event: "billing.webhook.signature_invalid",
            message: "Webhook de pagamento rejeitado por assinatura inválida.", code: "BILLING_SIGNATURE_INVALID",
            details: { has_data_id: Boolean(queryDataId), has_request_id: Boolean(reqId),
              has_timestamp: Boolean(signatureParts.ts), has_signature_hash: Boolean(signatureParts.v1) } });
          return res.status(401).json({ success: false, error: "Assinatura invalida" });
        }
      } catch (e) {
        return res.status(401).json({ success: false, error: "Assinatura invalida" });
      }
    }

    res.status(200).json({ success: true });
    const topic = body.type || body.action || req.query.type || req.query.topic || "";
    if (String(topic).toLowerCase().includes("payment") && dataId) {
      await ttsCreditRoutes.handlePaymentWebhook(dataId);
      return;
    }
    if (!String(topic).toLowerCase().includes("preapproval") || !dataId) return;
    try {
      const r = await mpFetch(`/preapproval/${dataId}`);
      if (r.status !== 200) return;
      const p = r.data;
      const userId = parseInt(p.external_reference, 10);
      if (!userId) return;
      const u = db.getUserById(userId);
      if (!u) return;
      const status = p.status;
      let expiresAt = null;
      if (p.next_payment_date) expiresAt = p.next_payment_date;
      if (status === "authorized") {
        db.updateUser(userId, { subscription_status: "active", status: "active", subscription_id: dataId, plan_expires_at: expiresAt || u.plan_expires_at });
      } else {
        db.updateUser(userId, { subscription_status: status, subscription_id: dataId });
        if (["cancelled", "expired"].includes(status)) {
          db.updateUser(userId, { status: "disabled" });
        }
      }
    } catch (e) {}
  });
};
