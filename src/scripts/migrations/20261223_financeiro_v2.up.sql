-- Financeiro v2: tenant administrators and auditable commission closures.
ALTER TABLE users
  ADD COLUMN is_tenant_admin BOOLEAN NOT NULL DEFAULT FALSE;

-- Promote the sole provider account for existing tenants; ambiguous tenants stay non-admin.
UPDATE users u
   SET is_tenant_admin = TRUE
 WHERE u.role = 'provider'
   AND u.tenant_id IS NOT NULL
   AND (SELECT COUNT(*) FROM users x WHERE x.tenant_id = u.tenant_id AND x.role = 'provider') = 1
   AND EXISTS (SELECT 1 FROM providers p WHERE p.id = u.provider_id AND p.tenant_id = u.tenant_id);

ALTER TABLE users
  ADD CONSTRAINT users_id_tenant_id_key UNIQUE (id, tenant_id);

ALTER TABLE transactions
  ADD CONSTRAINT transactions_id_professional_tenant_key UNIQUE (id, professional_id, tenant_id);

CREATE TABLE commission_closures (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  professional_id TEXT NOT NULL,
  period_start DATE NOT NULL,
  period_end DATE NOT NULL,
  revenue_total_cents INTEGER NOT NULL CHECK (revenue_total_cents > 0),
  commission_total_cents INTEGER NOT NULL CHECK (commission_total_cents > 0),
  revenue_count INTEGER NOT NULL CHECK (revenue_count > 0),
  transaction_id TEXT NOT NULL UNIQUE,
  created_by_user_id TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT commission_closures_period_chk CHECK (period_end >= period_start),
  CONSTRAINT commission_closures_period_key UNIQUE (tenant_id, professional_id, period_start, period_end),
  CONSTRAINT commission_closures_id_professional_tenant_key UNIQUE (id, professional_id, tenant_id),
  CONSTRAINT commission_closures_professional_tenant_fkey
    FOREIGN KEY (professional_id, tenant_id) REFERENCES providers(id, tenant_id) ON DELETE RESTRICT,
  CONSTRAINT commission_closures_transaction_fkey
    FOREIGN KEY (transaction_id, professional_id, tenant_id)
    REFERENCES transactions(id, professional_id, tenant_id) ON DELETE RESTRICT,
  CONSTRAINT commission_closures_created_by_tenant_fkey
    FOREIGN KEY (created_by_user_id, tenant_id) REFERENCES users(id, tenant_id) ON DELETE RESTRICT
);

CREATE TABLE commission_closure_items (
  id TEXT PRIMARY KEY,
  closure_id TEXT NOT NULL,
  revenue_transaction_id TEXT NOT NULL UNIQUE,
  professional_id TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  revenue_amount_cents INTEGER NOT NULL CHECK (revenue_amount_cents > 0),
  commission_percentage NUMERIC(5,2) NOT NULL CHECK (commission_percentage >= 0 AND commission_percentage <= 100),
  commission_amount_cents INTEGER NOT NULL CHECK (commission_amount_cents >= 0),
  CONSTRAINT commission_closure_items_closure_fkey
    FOREIGN KEY (closure_id, professional_id, tenant_id)
    REFERENCES commission_closures(id, professional_id, tenant_id) ON DELETE CASCADE,
  CONSTRAINT commission_closure_items_revenue_fkey
    FOREIGN KEY (revenue_transaction_id, professional_id, tenant_id)
    REFERENCES transactions(id, professional_id, tenant_id) ON DELETE RESTRICT,
  CONSTRAINT commission_closure_items_closure_revenue_key UNIQUE (closure_id, revenue_transaction_id)
);

CREATE INDEX commission_closures_tenant_period_idx
  ON commission_closures (tenant_id, period_start DESC, period_end DESC);
CREATE INDEX commission_closure_items_closure_idx
  ON commission_closure_items (closure_id);
