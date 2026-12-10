module.exports = function createPublicOverlaysDb(db) {
  function getOverlayCredentialByTenant(tenantId) {
    return db.prepare("SELECT * FROM overlay_public_credentials WHERE tenant_id = ?").get(tenantId) || null;
  }

  function getOverlayCredentialByHash(tokenHash) {
    return db.prepare("SELECT * FROM overlay_public_credentials WHERE token_hash = ?").get(String(tokenHash || "")) || null;
  }

  function saveOverlayCredential({ tenantId, tokenHash, tokenCiphertext, now = Date.now() }) {
    db.prepare(`INSERT INTO overlay_public_credentials (tenant_id, token_hash, token_ciphertext, notice_ack_at, created_at, updated_at)
      VALUES (?, ?, ?, NULL, ?, ?)
      ON CONFLICT(tenant_id) DO UPDATE SET token_hash = excluded.token_hash,
        token_ciphertext = excluded.token_ciphertext, notice_ack_at = NULL, updated_at = excluded.updated_at`)
      .run(tenantId, String(tokenHash), String(tokenCiphertext), now, now);
    return getOverlayCredentialByTenant(tenantId);
  }

  function acknowledgeOverlayLinkMigration(tenantId, now = Date.now()) {
    return db.prepare("UPDATE overlay_public_credentials SET notice_ack_at = ?, updated_at = ? WHERE tenant_id = ?")
      .run(now, now, tenantId).changes > 0;
  }

  return { getOverlayCredentialByTenant, getOverlayCredentialByHash, saveOverlayCredential, acknowledgeOverlayLinkMigration };
};
