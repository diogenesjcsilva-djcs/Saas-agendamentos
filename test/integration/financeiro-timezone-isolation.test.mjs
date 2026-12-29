import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';

const baseUrl = process.env.TEST_BASE_URL || 'http://127.0.0.1:3000/api';
const db = new pg.Client({
  connectionString: process.env.TEST_DATABASE_URL || process.env.DATABASE_URL,
  ssl: process.env.TEST_DATABASE_SSL === 'false' || process.env.DATABASE_SSL === 'false'
    ? false : { rejectUnauthorized: true }
});

let tenantA, tenantB, tokenA, tokenB, providerA, providerB;

async function request(path, { method = 'GET', token, body } = {}) {
  const response = await fetch(baseUrl + path, {
    method,
    headers: {
      ...(body ? { 'content-type': 'application/json' } : {}),
      ...(token ? { authorization: 'Bearer ' + token } : {})
    },
    ...(body ? { body: JSON.stringify(body) } : {})
  });
  const text = await response.text();
  let data;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  return { response, data };
}

async function createTenant(label) {
  const result = await request('/tenants', { method: 'POST', body: {
    name: 'Finance timezone ' + label,
    slug: 'finance-timezone-' + label + '-' + Date.now(),
    description: 'Isolated finance timezone integration test',
    themeColor: 'indigo',
    ownerName: 'Finance timezone owner ' + label,
    email: 'finance-timezone-' + label + '-' + Date.now() + '@example.test',
    password: 'Finance-Timezone-Integration-2026!'
  }});
  assert.equal(result.response.status, 201, JSON.stringify(result.data));
  return result.data;
}

before(async () => {
  await db.connect();
  const [a, b] = await Promise.all([createTenant('alpha'), createTenant('beta')]);
  tenantA = a.tenant;
  tenantB = b.tenant;
  tokenA = a.token;
  tokenB = b.token;
  providerA = (await request('/auth/me', { token: tokenA })).data.user.providerId;
  providerB = (await request('/auth/me', { token: tokenB })).data.user.providerId;
});

after(async () => {
  await db.end();
});

test('commission preview aggregates by the provider timezone and never exposes another tenant provider', async () => {
  const updated = await request('/financeiro/profissionais/' + encodeURIComponent(providerB), {
    method: 'PATCH',
    token: tokenB,
    body: { timeZone: 'America/Los_Angeles', commissionDefault: 10 }
  });
  assert.equal(updated.response.status, 200, JSON.stringify(updated.data));
  assert.equal(updated.data.timeZone, 'America/Los_Angeles');

  const beforeLocalMidnightId = 'finance-tz-before-midnight-' + Date.now();
  const afterLocalMidnightId = 'finance-tz-after-midnight-' + Date.now();
  await db.query(
    `INSERT INTO transactions
      (id, tenant_id, type, amount_cents, status, professional_id, category, incurred_at)
     VALUES
      ($1, $2, 'receita', 99000, 'pago', $3, 'servico', '2024-01-15T07:30:00Z'),
      ($4, $2, 'receita', 20000, 'pago', $3, 'servico', '2024-01-15T08:30:00Z')`,
    [beforeLocalMidnightId, tenantB.id, providerB, afterLocalMidnightId]
  );

  const preview = await request(
    '/financeiro/fechamentos-comissao/previa?professionalId=' +
      encodeURIComponent(providerB) + '&periodStart=2024-01-15&periodEnd=2024-01-15',
    { token: tokenB }
  );
  assert.equal(preview.response.status, 200, JSON.stringify(preview.data));
  assert.equal(preview.data.revenueCount, 1);
  assert.equal(Number(preview.data.revenueTotalCents), 20000);
  assert.equal(Number(preview.data.commissionTotalCents), 2000);

  const crossTenant = await request(
    '/financeiro/fechamentos-comissao/previa?professionalId=' +
      encodeURIComponent(providerA) + '&periodStart=2024-01-15&periodEnd=2024-01-15',
    { token: tokenB }
  );
  assert.equal(crossTenant.response.status, 404);
});
