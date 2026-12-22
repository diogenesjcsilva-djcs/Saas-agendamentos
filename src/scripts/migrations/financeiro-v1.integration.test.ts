import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';

const databaseUrl = process.env.TEST_DATABASE_URL;
const shouldSkip = !databaseUrl;
const client = databaseUrl ? new pg.Client({
  connectionString: databaseUrl,
  ssl: process.env.TEST_DATABASE_SSL === 'false' ? false : { rejectUnauthorized: true }
}) : null;

before(async () => {
  if (client) await client.connect();
});

after(async () => {
  if (client) await client.end();
});

async function expectRejectedInSavepoint(
  label: string,
  operation: () => Promise<unknown>,
  pattern: RegExp
) {
  assert.ok(client);
  await client.query(`SAVEPOINT ${label}`);
  try {
    await assert.rejects(operation, pattern);
  } finally {
    await client.query(`ROLLBACK TO SAVEPOINT ${label}`);
    await client.query(`RELEASE SAVEPOINT ${label}`);
  }
}

test('financeiro v1 enforces amount, tenant ownership and duplicate revenue constraints', { skip: shouldSkip }, async () => {
  assert.ok(client);
  const schema = await client.query(
    `SELECT to_regclass('public.transactions') AS transactions,
            to_regclass('public.commission_rules') AS commission_rules`
  );
  assert.ok(schema.rows[0].transactions, 'apply the financeiro v1 migration before running this test');
  assert.ok(schema.rows[0].commission_rules, 'apply the financeiro v1 migration before running this test');

  await client.query('BEGIN');
  const suffix = `finance-test-${Date.now()}`;
  const tenantId = `${suffix}-tenant`;
  const otherTenantId = `${suffix}-other`;
  const providerId = `${suffix}-provider`;
  const otherProviderId = `${suffix}-other-provider`;
  const bookingId = `${suffix}-booking`;
  const otherBookingId = `${suffix}-other-booking`;

  try {
    await client.query('INSERT INTO tenants (id, name, slug) VALUES ($1, $2, $3), ($4, $5, $6)', [
      tenantId, 'Finance test', `${suffix}-slug`, otherTenantId, 'Other tenant', `${suffix}-other-slug`
    ]);
    await client.query('INSERT INTO providers (id, tenant_id, name, email) VALUES ($1, $2, $3, $4), ($5, $6, $7, $8)', [
      providerId, tenantId, 'Provider test', `${suffix}@example.test`,
      otherProviderId, otherTenantId, 'Other provider', `other-${suffix}@example.test`
    ]);
    await client.query(
      `INSERT INTO bookings
        (id, provider_id, tenant_id, starts_at, ends_at, client_name, client_email, client_phone, status)
       VALUES ($1, $2, $3, NOW(), NOW() + INTERVAL '30 minutes', $4, $5, $6, $7)`,
      [bookingId, providerId, tenantId, 'Client test', `${suffix}-client@example.test`, '000', 'completed']
    );

    await client.query(
      `INSERT INTO bookings
        (id, provider_id, tenant_id, starts_at, ends_at, client_name, client_email, client_phone, status)
       VALUES ($1, $2, $3, NOW(), NOW() + INTERVAL '30 minutes', $4, $5, $6, $7)`,
      [otherBookingId, otherProviderId, otherTenantId, 'Other client', `other-${suffix}@example.test`, '000', 'completed']
    );

    let revenueSequence = 0;
    const insertRevenue = () => client!.query(
      `INSERT INTO transactions
        (id, tenant_id, type, amount_cents, status, appointment_id, professional_id, category, incurred_at)
       VALUES ($1, $2, 'receita', 5000, 'pago', $3, $4, 'servico', NOW())`,
      [`${suffix}-revenue-${++revenueSequence}`, tenantId, bookingId, providerId]
    );

    await insertRevenue();
    await expectRejectedInSavepoint(
      'duplicate_revenue',
      insertRevenue,
      /transactions_one_revenue_per_appointment_uidx|duplicate key/i
    );

    await expectRejectedInSavepoint(
      'wrong_tenant',
      () => client!.query(
        `INSERT INTO transactions
          (id, tenant_id, type, amount_cents, professional_id, category, incurred_at)
         VALUES ($1, $2, 'despesa', 100, $3, 'teste', NOW())`,
        [`${suffix}-bad-tenant`, tenantId, otherProviderId]
      ),
      /transactions_professional_tenant_fkey|foreign key/i
    );

    await expectRejectedInSavepoint(
      'wrong_booking_owner',
      () => client!.query(
        `INSERT INTO transactions
          (id, tenant_id, type, amount_cents, appointment_id, professional_id, category, incurred_at)
         VALUES ($1, $2, 'receita', 100, $3, $4, 'teste', NOW())`,
        [`${suffix}-wrong-booking`, tenantId, otherBookingId, providerId]
      ),
      /transactions_appointment_professional_tenant_fkey|foreign key/i
    );

    await expectRejectedInSavepoint(
      'invalid_amount',
      () => client!.query(
        `INSERT INTO transactions
          (id, tenant_id, type, amount_cents, professional_id, category, incurred_at)
         VALUES ($1, $2, 'despesa', 0, $3, 'teste', NOW())`,
        [`${suffix}-bad-amount`, tenantId, providerId]
      ),
      /transactions_amount_cents_check|check constraint/i
    );
    await client.query('DELETE FROM bookings WHERE id = $1', [bookingId]);
    const preserved = await client.query(
      'SELECT id, appointment_id FROM transactions WHERE id = $1',
      [`${suffix}-revenue-1`]
    );
    assert.equal(preserved.rowCount, 1, 'deleting a booking must not delete its financial transaction');
    assert.equal(preserved.rows[0].appointment_id, null, 'booking deletion should only detach the appointment reference');
  } finally {
    await client.query('ROLLBACK');
  }
});
