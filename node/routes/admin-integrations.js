const crypto = require("crypto");
const maskSecret = require("../lib/mask-secret");

const PROVIDERS = new Set(["elevenlabs", "openrouter", "starsg", "cartesia", "mercadopago"]);

module.exports = function registerAdminIntegrationRoutes(app, {
  auth, integrationSecrets, providerConfig, checkoutConfig, getDaemonOpenRouterKey, getDaemonStarsgKey = () => "",
  setDaemonSigningKey = () => false, getDaemonSigningKey = () => "", log,
}) {
  const testState = new Map();
  const trace = () => crypto.randomUUID();
  const report = (actorId, event, level, message, details = {}, code, category = level === "error" ? "error" : "system") => log({
    category, level,
    event, message, code, source: "node", trace_id: trace(),
    details: { actor_id: actorId, ...details },
  });
  const status = () => {
    const openrouter = integrationSecrets.read("openrouter");
    const starsg = integrationSecrets.read("starsg");
    const cartesia = integrationSecrets.read("cartesia") || { secret: "", source: "none" };
    const mercadopago = integrationSecrets.read("mercadopago");
    const publicKey = integrationSecrets.read("mercadopago_public_key");
    const webhook = integrationSecrets.read("mercadopago_webhook");
    const eulerstream = integrationSecrets.read("eulerstream_signing");
    const checkout = checkoutConfig.read();
    const elevenlabs = providerConfig.read();
    return {
      success: true,
      integrations: {
        elevenlabs: { configured: Boolean(elevenlabs.apiKey), source: elevenlabs.source,
          api_key_masked: maskSecret(elevenlabs.apiKey) },
        openrouter: { configured: Boolean(openrouter.secret), source: openrouter.source,
          api_key_masked: maskSecret(openrouter.secret),
          daemon_restart_required: openrouter.secret !== getDaemonOpenRouterKey() },
        starsg: { configured: Boolean(starsg.secret), source: starsg.source,
          api_key_masked: maskSecret(starsg.secret),
          daemon_restart_required: starsg.secret !== getDaemonStarsgKey() },
        cartesia: { configured: Boolean(cartesia.secret), source: cartesia.source,
          api_key_masked: maskSecret(cartesia.secret) },
        mercadopago: { configured: Boolean(mercadopago.secret), source: mercadopago.source,
          access_token_masked: maskSecret(mercadopago.secret),
          public_key_configured: Boolean(publicKey.secret), public_key_masked: maskSecret(publicKey.secret), public_key_source: publicKey.source,
          webhook_secret_configured: Boolean(webhook.secret), webhook_secret_masked: maskSecret(webhook.secret), webhook_source: webhook.source,
          public_base_url: checkout.publicBaseUrl, public_base_url_source: checkout.source },
        eulerstream: { configured: Boolean(eulerstream.secret), source: eulerstream.source,
          api_key_masked: maskSecret(eulerstream.secret),
          daemon_restart_required: eulerstream.secret !== getDaemonSigningKey() },
      },
    };
  };
  app.get("/api/admin/integrations", auth.requireAdmin, (req, res) => {
    res.set("Cache-Control", "no-store").json(status());
  });

  app.put("/api/admin/integrations/openrouter", auth.requireAdmin, (req, res) => {
    const { api_key: apiKey, clear } = req.body || {};
    const key = typeof apiKey === "string" ? apiKey.trim() : "";
    if ((clear !== undefined && typeof clear !== "boolean") || (clear === true && key)
        || (clear !== true && !/^[\x21-\x7e]{10,4096}$/.test(key)))
      return res.status(400).json({ success: false, error: "Informe uma chave válida ou escolha remover a chave." });
    try {
      integrationSecrets.save("openrouter", clear === true ? "" : key);
      report(req.user.id, "integrations.openrouter.saved", "info", "Configuração do OpenRouter atualizada.",
        { operation: clear === true ? "clear" : "replace" });
      res.set("Cache-Control", "no-store").json(status());
    } catch {
      report(req.user.id, "integrations.openrouter.save_failed", "error", "Falha ao salvar o OpenRouter.",
        { code: "CONFIG_SAVE_FAILED" }, "CONFIG_SAVE_FAILED");
      res.status(500).json({ success: false, error: "Não foi possível salvar a configuração do OpenRouter." });
    }
  });

  app.put("/api/admin/integrations/starsg", auth.requireAdmin, (req, res) => {
    const { api_key: apiKey, clear } = req.body || {};
    const key = typeof apiKey === "string" ? apiKey.trim() : "";
    if ((clear !== undefined && typeof clear !== "boolean") || (clear === true && key)
        || (clear !== true && !/^[\x21-\x7e]{10,4096}$/.test(key)))
      return res.status(400).json({ success: false, error: "Informe uma chave válida ou escolha remover a chave." });
    try {
      integrationSecrets.save("starsg", clear === true ? "" : key);
      report(req.user.id, "integrations.starsg.saved", "info", "Configuração da StarsG atualizada.",
        { operation: clear === true ? "clear" : "replace" }, undefined, "diagnostic");
      res.set("Cache-Control", "no-store").json(status());
    } catch {
      report(req.user.id, "integrations.starsg.save_failed", "error", "Falha ao salvar a StarsG.",
        { code: "CONFIG_SAVE_FAILED" }, "CONFIG_SAVE_FAILED", "error");
      res.status(500).json({ success: false, error: "Não foi possível salvar a configuração da StarsG." });
    }
  });

  app.put("/api/admin/integrations/cartesia", auth.requireAdmin, (req, res) => {
    const { api_key: apiKey, clear } = req.body || {};
    const key = typeof apiKey === "string" ? apiKey.trim() : "";
    if ((clear !== undefined && typeof clear !== "boolean") || (clear === true && key)
        || (clear !== true && !/^[\x21-\x7e]{10,4096}$/.test(key)))
      return res.status(400).json({ success: false, error: "Informe uma chave válida ou escolha remover a chave." });
    if (clear !== true && !key.startsWith("sk_car_"))
      return res.status(400).json({ success: false, error: "A chave Cartesia deve ser o segredo completo que começa com sk_car_." });
    try {
      integrationSecrets.save("cartesia", clear === true ? "" : key);
      report(req.user.id, "integrations.cartesia.saved", "info", "Configuração do Cartesia atualizada.",
        { operation: clear === true ? "clear" : "replace" }, undefined, "diagnostic");
      res.set("Cache-Control", "no-store").json(status());
    } catch {
      report(req.user.id, "integrations.cartesia.save_failed", "error", "Falha ao salvar o Cartesia.",
        { code: "CONFIG_SAVE_FAILED" }, "CONFIG_SAVE_FAILED", "error");
      res.status(500).json({ success: false, error: "Não foi possível salvar a configuração do Cartesia." });
    }
  });

  app.put("/api/admin/integrations/eulerstream", auth.requireAdmin, (req, res) => {
    const body = req.body || {};
    const apiKey = typeof body.api_key === "string" ? body.api_key.trim() : "";
    const clear = body.clear === true;
    if ((body.clear !== undefined && typeof body.clear !== "boolean") || (clear && apiKey)
        || (!clear && !/^[\x21-\x7e]{10,4096}$/.test(apiKey)))
      return res.status(400).json({ success: false, error: "Informe uma chave válida ou escolha remover a chave." });
    const traceId = trace();
    const key = clear ? "" : apiKey;
    try {
      integrationSecrets.save("eulerstream_signing", key);
      const daemonCommandSent = setDaemonSigningKey(key, { trace_id: traceId, actor_id: req.user.id }) === true;
      log({ category: "connection", level: "info", event: "integrations.eulerstream.signing_key.saved",
        message: "Configuração de assinatura do TikTokLive atualizada.", code: clear ? "SIGNING_KEY_CLEARED" : "SIGNING_KEY_SAVED",
        source: "node", trace_id: traceId,
        details: { actor_id: req.user.id, operation: clear ? "clear" : "replace",
          key_configured: Boolean(key), daemon_command_sent: daemonCommandSent } });
      res.set("Cache-Control", "no-store").json({ ...status(), daemon_command_sent: daemonCommandSent });
    } catch {
      log({ category: "error", level: "error", event: "integrations.eulerstream.signing_key.save_failed",
        message: "Falha ao salvar a configuração de assinatura do TikTokLive.", code: "CONFIG_SAVE_FAILED",
        source: "node", trace_id: traceId, details: { actor_id: req.user.id } });
      res.status(500).json({ success: false, error: "Não foi possível salvar a chave de assinatura." });
    }
  });

  app.put("/api/admin/integrations/mercadopago", auth.requireAdmin, (req, res) => {
    const body = req.body || {};
    const accessToken = typeof body.access_token === "string" ? body.access_token.trim() : "";
    const publicKey = typeof body.public_key === "string" ? body.public_key.trim() : "";
    const webhookSecret = typeof body.webhook_secret === "string" ? body.webhook_secret.trim() : "";
    const publicBaseUrl = typeof body.public_base_url === "string" ? body.public_base_url.trim() : "";
    const clearAccess = body.clear_access_token === true;
    const clearPublicKey = body.clear_public_key === true;
    const clearWebhook = body.clear_webhook_secret === true;
    const clearBaseUrl = body.clear_public_base_url === true;
    if ((body.clear_access_token !== undefined && typeof body.clear_access_token !== "boolean")
        || (body.clear_public_key !== undefined && typeof body.clear_public_key !== "boolean")
        || (body.clear_webhook_secret !== undefined && typeof body.clear_webhook_secret !== "boolean")
        || (body.clear_public_base_url !== undefined && typeof body.clear_public_base_url !== "boolean")
        || (clearAccess && accessToken) || (clearPublicKey && publicKey) || (clearWebhook && webhookSecret) || (clearBaseUrl && publicBaseUrl)
        || (accessToken && !/^[\x21-\x7e]{10,4096}$/.test(accessToken))
        || (publicKey && !/^[\x21-\x7e]{10,4096}$/.test(publicKey))
        || (webhookSecret && !/^[\x21-\x7e]{10,1024}$/.test(webhookSecret))
        || (publicBaseUrl && !checkoutConfig.normalizePublicBaseUrl(publicBaseUrl))
        || (!accessToken && !publicKey && !webhookSecret && !publicBaseUrl && !clearAccess && !clearPublicKey && !clearWebhook && !clearBaseUrl))
      return res.status(400).json({ success: false, error: "Informe uma credencial válida ou marque qual deseja remover." });
    try {
      if (accessToken || clearAccess) integrationSecrets.save("mercadopago", clearAccess ? "" : accessToken);
      if (publicKey || clearPublicKey) integrationSecrets.save("mercadopago_public_key", clearPublicKey ? "" : publicKey);
      if (webhookSecret || clearWebhook) integrationSecrets.save("mercadopago_webhook", clearWebhook ? "" : webhookSecret);
      if (clearBaseUrl) checkoutConfig.clear();
      else if (publicBaseUrl) checkoutConfig.save(publicBaseUrl);
      report(req.user.id, "integrations.mercadopago.saved", "info", "Configuração do Mercado Pago atualizada.",
        { access_token_changed: Boolean(accessToken || clearAccess), webhook_secret_changed: Boolean(webhookSecret || clearWebhook),
          public_key_changed: Boolean(publicKey || clearPublicKey),
          public_base_url_changed: Boolean(publicBaseUrl || clearBaseUrl) });
      res.set("Cache-Control", "no-store").json(status());
    } catch {
      report(req.user.id, "integrations.mercadopago.save_failed", "error", "Falha ao salvar o Mercado Pago.",
        { code: "CONFIG_SAVE_FAILED" }, "CONFIG_SAVE_FAILED");
      res.status(500).json({ success: false, error: "Não foi possível salvar a configuração do Mercado Pago." });
    }
  });

  app.post("/api/admin/integrations/:provider/test", auth.requireAdmin, async (req, res) => {
    const provider = String(req.params.provider || "");
    if (!PROVIDERS.has(provider)) return res.status(404).json({ success: false, error: "Integração desconhecida." });
    const draft = req.body?.api_key ?? req.body?.access_token;
    const key = typeof draft === "string" ? draft.trim()
      : provider === "elevenlabs" ? providerConfig.read().apiKey
      : integrationSecrets.read(provider === "mercadopago" ? "mercadopago" : provider).secret;
    if (!key) return res.status(400).json({ success: false, error: "Configure a chave da API antes de testar." });
    if (!/^[\x21-\x7e]{10,4096}$/.test(key))
      return res.status(400).json({ success: false, error: "A chave informada tem formato inválido." });
    const testKey = `${req.user.id}:${provider}`;
    const now = Date.now();
    const previousTest = testState.get(testKey);
    if (previousTest?.inFlight || (previousTest && now - previousTest.startedAt < 3000))
      return res.status(429).json({ success: false, error: "Aguarde um instante antes de testar esta integração novamente." });
    testState.set(testKey, { startedAt: now, inFlight: true });
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10000);
    let response;
    try {
      if (provider === "elevenlabs") response = await fetch("https://api.elevenlabs.io/v2/voices?page_size=100", {
        headers: { "xi-api-key": key }, signal: controller.signal,
      });
      else if (provider === "openrouter") response = await fetch("https://openrouter.ai/api/v1/key", {
        headers: { Authorization: `Bearer ${key}` }, signal: controller.signal,
      });
      else if (provider === "starsg") response = await fetch("https://api.starsg.ai/v1/models", {
        headers: { Authorization: `Bearer ${key}` }, signal: controller.signal,
      });
      else if (provider === "cartesia") response = await fetch("https://api.cartesia.ai/voices?is_owner=true&limit=1", {
        headers: { Authorization: `Bearer ${key}`, "Cartesia-Version": "2026-08-14" }, signal: controller.signal,
      });
      else response = await fetch("https://api.mercadolibre.com/users/me", {
        headers: { Authorization: `Bearer ${key}` }, signal: controller.signal,
      });
      const payload = response.headers.get("content-type")?.includes("application/json") ? await response.json() : null;
      if (!response.ok) {
        const elevenKeyIdUsed = provider === "elevenlabs"
          && payload?.detail?.code === "api_key_id_used_as_api_key";
        const elevenInvalidKeyFormat = provider === "elevenlabs"
          && payload?.detail?.code === "invalid_api_key";
        const elevenVoicesPermissionMissing = provider === "elevenlabs"
          && /missing the permission voices_read/i.test(String(payload?.detail?.message || ""));
        const code = elevenKeyIdUsed ? "ELEVENLABS_KEY_ID_USED"
          : elevenInvalidKeyFormat ? "ELEVENLABS_KEY_FORMAT_INVALID"
          : elevenVoicesPermissionMissing ? "ELEVENLABS_VOICES_READ_MISSING"
          : response.status === 401 || (response.status === 403 && provider !== "elevenlabs") ? "INVALID_CREDENTIALS"
          : provider === "elevenlabs" && response.status === 403 ? "CREDENTIAL_RESTRICTED"
          : response.status === 429 ? "PROVIDER_RATE_LIMITED" : "PROVIDER_TEST_FAILED";
        const keyLengthMismatch = typeof payload?.detail?.message === "string"
          ? payload.detail.message.match(/exactly (\d+) characters, got (\d+)/i) : null;
        report(req.user.id, "integrations.test.failed", "warning", "Teste de integração recusado pelo provedor.",
          { provider, http_status: response.status, code }, code);
        return res.status(502).json({ success: false, error: code === "INVALID_CREDENTIALS"
          ? provider === "elevenlabs" ? "A ElevenLabs não reconheceu esta chave. Confira se copiou a chave completa e se ela continua ativa."
            : "O provedor recusou a credencial. Confira se ela está correta e ativa."
          : code === "ELEVENLABS_KEY_ID_USED" ? "Você informou o ID da chave, não a chave secreta da API. Na ElevenLabs, crie ou gire uma chave e cole o valor secreto completo (ele começa com sk_)."
          : code === "ELEVENLABS_KEY_FORMAT_INVALID" ? keyLengthMismatch
            ? `A ElevenLabs rejeitou o tamanho da chave: esperava ${keyLengthMismatch[1]} caracteres e recebeu ${keyLengthMismatch[2]}. Confira se copiou somente o segredo completo, sem texto extra.`
            : "A ElevenLabs rejeitou o formato da chave. Copie somente o segredo completo exibido ao criar ou girar a chave."
          : code === "ELEVENLABS_VOICES_READ_MISSING" ? "A chave foi reconhecida, mas não tem a permissão voices_read. Edite ou crie uma chave na ElevenLabs com leitura de vozes habilitada e salve o novo segredo aqui."
          : code === "CREDENTIAL_RESTRICTED" ? "A ElevenLabs recusou o acesso ao catálogo. Confira as permissões de leitura de vozes e a lista de IPs permitidos da chave."
          : code === "PROVIDER_RATE_LIMITED" ? "O provedor limitou os testes. Tente novamente em instantes."
            : "O provedor não concluiu o teste. Tente novamente mais tarde." });
      }
      let account = "Conexão validada";
      if (provider === "elevenlabs") {
        if (!Array.isArray(payload?.voices)) {
          report(req.user.id, "integrations.test.failed", "warning", "Resposta inválida no teste de integração.",
            { provider, http_status: response.status, code: "PROVIDER_RESPONSE_INVALID" }, "PROVIDER_RESPONSE_INVALID");
          return res.status(502).json({ success: false, error: "A ElevenLabs respondeu, mas não retornou o catálogo de vozes esperado." });
        }
        account = "Catálogo de vozes acessível";
      }
      if (provider === "openrouter") account = "Chave OpenRouter validada";
      if (provider === "starsg") account = "Chave autenticada; catálogo de vozes é validado separadamente";
      if (provider === "cartesia") {
        if (!Array.isArray(payload?.data)) {
          report(req.user.id, "integrations.test.failed", "warning", "Resposta inválida no teste de integração.",
            { provider, http_status: response.status, code: "PROVIDER_RESPONSE_INVALID" }, "PROVIDER_RESPONSE_INVALID");
          return res.status(502).json({ success: false, error: "O Cartesia respondeu, mas não retornou o catálogo de vozes esperado." });
        }
        account = "Chave validada; catálogo de vozes próprias acessível";
      }
      if (provider === "mercadopago") account = payload?.nickname || "Conta autenticada";
      report(req.user.id, "integrations.test.succeeded", "info", "Teste de integração concluído.",
        { provider, http_status: response.status });
      res.set("Cache-Control", "no-store").json({ success: true, provider, account });
    } catch (error) {
      const code = error?.name === "AbortError" ? "PROVIDER_TEST_TIMEOUT" : "PROVIDER_UNAVAILABLE";
      report(req.user.id, "integrations.test.failed", "warning", "Não foi possível concluir o teste da integração.",
        { provider, code }, code);
      res.status(502).json({ success: false, error: code === "PROVIDER_TEST_TIMEOUT"
        ? "O teste excedeu o tempo limite. Tente novamente."
        : "Não foi possível alcançar o provedor neste momento." });
    } finally {
      clearTimeout(timer);
      const current = testState.get(testKey);
      if (current) current.inFlight = false;
    }
  });
};
