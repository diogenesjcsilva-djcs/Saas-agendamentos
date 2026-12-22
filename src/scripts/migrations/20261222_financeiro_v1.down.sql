-- Rollback Financeiro v1. Execute transactionally.
DROP TABLE IF EXISTS transactions;
DROP TABLE IF EXISTS commission_rules;

ALTER TABLE bookings
  DROP CONSTRAINT IF EXISTS bookings_tenant_id_fkey,
  DROP CONSTRAINT IF EXISTS bookings_id_provider_tenant_key,
  DROP COLUMN IF EXISTS tenant_id;

ALTER TABLE providers
  DROP CONSTRAINT IF EXISTS providers_id_tenant_id_key,
  DROP CONSTRAINT IF EXISTS providers_commission_default_range_chk,
  DROP COLUMN IF EXISTS commission_default,
  DROP COLUMN IF EXISTS active;
