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
  if (client) {
    await client.query('ROLLBACK').catch(() => undefined);
    await client.end();
  }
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

test('financeiro v1 enforces money, tenant ownership and duplicate revenue constraints', { skip: shouldSkip }, async () => {
  assert.ok(client);
  await client.query('BEGIN');
  await client.query('SAVEPOINT financeiro_v1_test');

  const suffix = `test-${Date.now()}`;
  const tenantId = `${suffix}-tenant`;
  const otherTenantId = `${suffix}-other`;
  const providerId = `${suffix}-provider`;
  const otherProviderId = `${suffix}-other-provider`;
  const bookingId = `${suffix}-booking`;

  try {
    await client.query('INSERT INTO tenants (id, name, slug) VALUES ($1, $2, $3), ($4, $5, $6)', [
      tenantId, 'Finance test', `${suffix}-slug`, otherTenantId, 'Other tenant', `${suffix}-other-slug`
    ]);
    await client.query('INSERT INTO providers (id, tenant_id, name, email) VALUES ($1, $2, $3, $4), ($5, $6, $7, $8)', [
      providerId, tenantId, 'Provider test', `${suffix}@example.test`,
      otherProviderId, otherTenantId, 'Other provider', `other-${suffix}@example.test`
    ]);
    await client.query(
      'INSERT INTO bookings (id, provider_id, tenant_id, starts_at, ends_at, client_name, client_email, client_phone, status) VALUES ($1, $2, $3, NOW(), NOW() + INTERVAL \'30 minutes\', $4, $5, $6, $7)',
      [bookingId, providerId, tenantId, 'Client test', `${suffix}-client@example.test`, '000', 'completed']
    );

    let revenueSequence = 0;\n    const insertRevenue = () => client!.query(
      `INSERT INTO transactions
        (id, tenant_id, type, amount_cents, status, appointment_id, professional_id, category, incurred_at)
       VALUES ($1, $2, 'receita', 5000, 'pago', $3, $4, 'servico', NOW())`,
      [`${suffix}-revenue`, tenantId, bookingId, providerId]
    );

    await insertRevenue();
    await assert.rejects(insertRevenue, /transactions_one_revenue_per_appointment_uidx|duplicate key/i);

    await assert.rejects(
      client.query(
        `INSERT INTO transactions
          (id, tenant_id, type, amount_cents, professional_id, category, incurred_at)
         VALUES ($1, $2, 'despesa', 100, $3, 'teste', NOW())`,
        [`${suffix}-bad-tenant`, tenantId, otherProviderId]
      ),
      /transactions_professional_tenant_fkey|foreign key/i
    );

    await assert.rejects(
      client.query(
        `INSERT INTO transactions
          (id, tenant_id, type, amount_cents, professional_id, category, incurred_at)
         VALUES ($1, $2, 'despesa', 0, $3, 'teste', NOW())`,
        [`${suffix}-bad-amount`, tenantId, providerId]
      ),
      /transactions_amount_cents_check|check constraint/i
    );
  } finally {
    await client.query('ROLLBACK TO SAVEPOINT financeiro_v1_test');
    await client.query('RELEASE SAVEPOINT financeiro_v1_test');
    await client.query('ROLLBACK');
  }
});
