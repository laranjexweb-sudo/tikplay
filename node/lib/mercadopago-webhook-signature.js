const crypto = require("crypto");

function parseSignatureHeader(value) {
  const fields = {};
  for (const part of String(value || "").split(",")) {
    const separator = part.indexOf("=");
    if (separator <= 0) continue;
    const key = part.slice(0, separator).trim().toLowerCase();
    const item = part.slice(separator + 1).trim();
    if ((key === "ts" || key === "v1") && item && fields[key] === undefined) fields[key] = item;
  }
  return fields;
}

function buildManifest({ dataId, requestId, timestamp } = {}) {
  const parts = [];
  if (dataId !== undefined && dataId !== null && String(dataId) !== "")
    parts.push(`id:${String(dataId)}`);
  if (requestId !== undefined && requestId !== null && String(requestId) !== "")
    parts.push(`request-id:${String(requestId)}`);
  if (timestamp !== undefined && timestamp !== null && String(timestamp) !== "")
    parts.push(`ts:${String(timestamp)}`);
  return parts.map(part => `${part};`).join("");
}

function verifyMercadoPagoWebhookSignature({ signature, requestId, dataId, secret } = {}) {
  const fields = parseSignatureHeader(signature);
  const v1 = fields.v1 || "";
  if (!secret || !/^\d{1,20}$/.test(fields.ts || "") || !/^[a-f0-9]{64}$/i.test(v1)) return false;

  const manifest = buildManifest({ dataId, requestId, timestamp: fields.ts });
  const expected = crypto.createHmac("sha256", secret).update(manifest).digest();
  const received = Buffer.from(v1, "hex");
  return received.length === expected.length && crypto.timingSafeEqual(received, expected);
}

module.exports = { buildManifest, parseSignatureHeader, verifyMercadoPagoWebhookSignature };
