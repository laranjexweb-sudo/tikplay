const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { buildManifest, parseSignatureHeader, verifyMercadoPagoWebhookSignature } = require("../lib/mercadopago-webhook-signature");

function sign(secret, manifest) {
  return crypto.createHmac("sha256", secret).update(manifest).digest("hex");
}

test("builds the Mercado Pago manifest in documented order", () => {
  assert.equal(buildManifest({ dataId: "9876", requestId: "request-1", timestamp: "1704908010" }),
    "id:9876;request-id:request-1;ts:1704908010;");
});

test("omits manifest pairs whose values are absent", () => {
  assert.equal(buildManifest({ dataId: "", requestId: "request-1", timestamp: "1704908010" }),
    "request-id:request-1;ts:1704908010;");
});

test("verifies a valid signature when the data id is present", () => {
  const secret = "local-test-secret";
  const manifest = "id:9876;request-id:request-1;ts:1704908010;";
  const signature = `ts=1704908010,v1=${sign(secret, manifest)}`;
  assert.equal(verifyMercadoPagoWebhookSignature({ signature, requestId: "request-1", dataId: "9876", secret }), true);
});

test("verifies a valid signature with an omitted data id pair", () => {
  const secret = "local-test-secret";
  const manifest = "request-id:request-1;ts:1704908010;";
  const signature = `v1=${sign(secret, manifest)}, ts=1704908010`;
  assert.equal(verifyMercadoPagoWebhookSignature({ signature, requestId: "request-1", dataId: "", secret }), true);
});

test("rejects a signature when the configured secret differs", () => {
  const signature = `ts=1704908010,v1=${sign("expected-secret", "id:9876;request-id:request-1;ts:1704908010;")}`;
  assert.equal(verifyMercadoPagoWebhookSignature({ signature, requestId: "request-1", dataId: "9876", secret: "other-secret" }), false);
});

test("parses only timestamp and signature hash fields", () => {
  assert.deepEqual(parseSignatureHeader("ts=1704908010, v1=abcdef, x=ignored"),
    { ts: "1704908010", v1: "abcdef" });
});
