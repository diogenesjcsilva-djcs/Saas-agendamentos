-- Professional access invitations: single-use, tenant-bound, hash-only tokens.
DO $$
BEGIN
  IF EXISTS (
    SELECT provider_id FROM users
     WHERE provider_id IS NOT NULL
     GROUP BY provider_id HAVING COUNT(*) > 1
  ) THEN
    RAISE EXCEPTION 'Cannot enforce one account per professional: duplicate users.provider_id values exist.';
  END IF;
END $$;

CREATE UNIQUE INDEX users_provider_id_unique_idx
  ON users (provider_id)
  WHERE provider_id IS NOT NULL;

CREATE TABLE professional_access_invites (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  provider_id TEXT NOT NULL,
  email TEXT NOT NULL,
  token_hash CHAR(64) NOT NULL UNIQUE,
  expires_at TIMESTAMPTZ NOT NULL,
  consumed_at TIMESTAMPTZ,
  revoked_at TIMESTAMPTZ,
  created_by_user_id TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT professional_access_invites_expiry_chk CHECK (expires_at > created_at),
  CONSTRAINT professional_access_invites_consumed_revoked_chk
    CHECK (consumed_at IS NULL OR revoked_at IS NULL),
  CONSTRAINT professional_access_invites_provider_tenant_fkey
    FOREIGN KEY (provider_id, tenant_id)
    REFERENCES providers(id, tenant_id) ON DELETE RESTRICT,
  CONSTRAINT professional_access_invites_creator_tenant_fkey
    FOREIGN KEY (created_by_user_id, tenant_id)
    REFERENCES users(id, tenant_id) ON DELETE RESTRICT
);

CREATE INDEX professional_access_invites_tenant_provider_idx
  ON professional_access_invites (tenant_id, provider_id, created_at DESC);
CREATE INDEX professional_access_invites_pending_expiry_idx
  ON professional_access_invites (expires_at)
  WHERE consumed_at IS NULL AND revoked_at IS NULL;
