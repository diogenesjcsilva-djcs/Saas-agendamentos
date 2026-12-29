-- Issue #25: immutable service-price snapshot for each booking.
-- Legacy bookings are backfilled from the current service price. This is the
-- best available historical value because older bookings did not store a price.
ALTER TABLE bookings
  ADD COLUMN service_price_cents INTEGER;

UPDATE bookings b
   SET service_price_cents = ROUND(s.price * 100)::INTEGER
  FROM services s
 WHERE s.id = b.service_id
   AND b.service_price_cents IS NULL;

ALTER TABLE bookings
  ADD CONSTRAINT bookings_service_price_cents_chk
  CHECK (service_price_cents IS NULL OR service_price_cents > 0);
