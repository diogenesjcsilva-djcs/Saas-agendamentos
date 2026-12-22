-- Generated commission expenses are intentionally retained on rollback.
DROP TABLE IF EXISTS commission_closure_items;
DROP TABLE IF EXISTS commission_closures;
ALTER TABLE transactions
  DROP CONSTRAINT IF EXISTS transactions_id_professional_tenant_key;
ALTER TABLE users
  DROP CONSTRAINT IF EXISTS users_id_tenant_id_key,
  DROP COLUMN IF EXISTS is_tenant_admin;
