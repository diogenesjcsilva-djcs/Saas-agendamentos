-- Rollback Issue #25 price snapshots. Revenue records are intentionally retained.
ALTER TABLE bookings
  DROP CONSTRAINT IF EXISTS bookings_service_price_cents_chk,
  DROP COLUMN IF EXISTS service_price_cents;
