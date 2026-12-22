-- Financeiro v1
-- Reuses providers as the professional entity. All identifiers remain TEXT.
-- This file is executed transactionally by run-migration.ts.

ALTER TABLE providers
  ADD COLUMN commission_default NUMERIC(5,2) NOT NULL DEFAULT 0,
  ADD COLUMN active BOOLEAN NOT NULL DEFAULT TRUE,
  ADD CONSTRAINT providers_commission_default_range_chk
    CHECK (commission_default >= 0 AND commission_default <= 100);

-- Preserve legacy bookings while making their tenant relationship explicit.
ALTER TABLE bookings ADD COLUMN tenant_id TEXT;
UPDATE bookings b
   SET tenant_id = p.tenant_id
  FROM providers p
 WHERE b.provider_id = p.id
   AND b.tenant_id IS NULL;

ALTER TABLE providers
  ADD CONSTRAINT providers_id_tenant_id_key UNIQUE (id, tenant_id);

ALTER TABLE bookings
  ADD CONSTRAINT bookings_id_provider_tenant_key
  UNIQUE (id, provider_id, tenant_id),
  ADD CONSTRAINT bookings_tenant_id_fkey
  FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE RESTRICT;

CREATE TABLE commission_rules (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  professional_id TEXT NOT NULL,
  percentage NUMERIC(5,2) NOT NULL
    CHECK (percentage >= 0 AND percentage <= 100),
  effective_from DATE NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT commission_rules_tenant_fkey
    FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE RESTRICT,
  CONSTRAINT commission_rules_professional_tenant_fkey
    FOREIGN KEY (professional_id, tenant_id)
    REFERENCES providers(id, tenant_id) ON DELETE RESTRICT,
  CONSTRAINT commission_rules_professional_effective_date_key
    UNIQUE (professional_id, effective_from)
);

CREATE INDEX commission_rules_tenant_effective_idx
  ON commission_rules (tenant_id, effective_from DESC);

CREATE TABLE transactions (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  type TEXT NOT NULL
    CHECK (type IN ('receita', 'despesa')),
  amount_cents INTEGER NOT NULL
    CHECK (amount_cents > 0),
  status TEXT NOT NULL DEFAULT 'pendente'
    CHECK (status IN ('pendente', 'pago', 'cancelado')),
  payment_method TEXT
    CHECK (payment_method IS NULL OR payment_method IN
      ('dinheiro', 'pix', 'cartao_credito', 'cartao_debito', 'transferencia')),
  appointment_id TEXT,
  professional_id TEXT NOT NULL,
  category VARCHAR(100) NOT NULL,
  description TEXT,
  incurred_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT transactions_tenant_fkey
    FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE RESTRICT,
  CONSTRAINT transactions_professional_tenant_fkey
    FOREIGN KEY (professional_id, tenant_id)
    REFERENCES providers(id, tenant_id) ON DELETE RESTRICT,
  CONSTRAINT transactions_appointment_professional_tenant_fkey
    FOREIGN KEY (appointment_id, professional_id, tenant_id)
    REFERENCES bookings(id, provider_id, tenant_id)
    ON DELETE SET NULL (appointment_id)
);

CREATE INDEX transactions_tenant_incurred_idx
  ON transactions (tenant_id, incurred_at DESC);
CREATE INDEX transactions_professional_idx
  ON transactions (professional_id);
CREATE INDEX transactions_appointment_idx
  ON transactions (appointment_id)
  WHERE appointment_id IS NOT NULL;

-- A booking may generate at most one revenue transaction, regardless of status.
CREATE UNIQUE INDEX transactions_one_revenue_per_appointment_uidx
  ON transactions (appointment_id)
  WHERE appointment_id IS NOT NULL AND type = 'receita';
