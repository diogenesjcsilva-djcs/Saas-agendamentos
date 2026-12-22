import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';

const baseUrl = process.env.TEST_BASE_URL || 'http://127.0.0.1:3000/api';
const db = new pg.Client({
  connectionString: process.env.TEST_DATABASE_URL || process.env.DATABASE_URL,
  ssl: process.env.TEST_DATABASE_SSL === 'false' || process.env.DATABASE_SSL === 'false' ? false : { rejectUnauthorized: true }
});
let tenantA, tenantB, tokenA, tokenB;
async function request(path, { method = 'GET', token, body } = {}) {
  const response = await fetch(baseUrl + path, {
    method,
    headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(token ? { authorization: 'Bearer ' + token } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {})
  });
  const text = await response.text();
  let data;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  return { response, data };
}
async function createTenant(label) {
  const r = await request('/tenants', { method: 'POST', body: {
    name: 'Finance API ' + label, slug: 'finance-api-' + label + '-' + Date.now(),
    description: 'Isolated finance API test', themeColor: 'indigo',
    ownerName: 'Finance Owner ' + label, email: 'finance-owner-' + label + '-' + Date.now() + '@example.test',
    password: 'Finance-Integration-Password-2026!'
  }});
  assert.equal(r.response.status, 201, JSON.stringify(r.data));
  return r.data;
}
before(async () => {
  await db.connect();
  const a = await createTenant('alpha');
  const b = await createTenant('beta');
  tenantA = a.tenant; tenantB = b.tenant; tokenA = a.token; tokenB = b.token;
});
after(async () => { await db.end(); });

test('professional CRUD is restricted to the tenant administrator and preserves soft-deleted records', async () => {
  const me = (await request('/auth/me', { token: tokenA })).data.user;
  assert.equal(me.isTenantAdmin, true);
  const created = await request('/financeiro/profissionais', { method: 'POST', token: tokenA, body: {
    name: 'Profissional Financeiro', email: 'professional-' + Date.now() + '@example.test',
    commissionDefault: 10, timeZone: 'America/Recife'
  }});
  assert.equal(created.response.status, 201, JSON.stringify(created.data));
  assert.equal(created.data.tenantId, tenantA.id);
  assert.equal(created.data.commissionDefault, 10);
  const listed = await request('/financeiro/profissionais', { token: tokenA });
  assert.ok(listed.data.some(item => item.id === created.data.id));
  const crossTenant = await request('/financeiro/profissionais/' + created.data.id, { method: 'PATCH', token: tokenB, body: { name: 'Ataque' } });
  assert.equal(crossTenant.response.status, 404);
  const disabled = await request('/financeiro/profissionais/' + created.data.id, { method: 'DELETE', token: tokenA });
  assert.equal(disabled.response.status, 200);
  assert.equal(disabled.data.active, false);
  const preserved = await db.query('SELECT id FROM providers WHERE id=$1 AND tenant_id=$2', [created.data.id, tenantA.id]);
  assert.equal(preserved.rowCount, 1);
});

test('commission rules preserve started history and allow future adjustments', async () => {
  const me = (await request('/auth/me', { token: tokenA })).data.user;
  const todayResult = await db.query("SELECT (NOW() AT TIME ZONE 'America/Recife')::date::text AS today");
  const today = todayResult.rows[0].today;
  const rule = await request('/financeiro/regras-comissao', { method: 'POST', token: tokenA, body: {
    professionalId: me.providerId, percentage: 5, effectiveFrom: today
  }});
  assert.equal(rule.response.status, 201, JSON.stringify(rule.data));
  const immutable = await request('/financeiro/regras-comissao/' + rule.data.id, { method: 'PATCH', token: tokenA, body: { percentage: 7 } });
  assert.equal(immutable.response.status, 409);
  const tomorrow = new Date(Date.parse(today + 'T00:00:00Z') + 86400000).toISOString().slice(0, 10);
  const future = await request('/financeiro/regras-comissao', { method: 'POST', token: tokenA, body: {
    professionalId: me.providerId, percentage: 8, effectiveFrom: tomorrow
  }});
  assert.equal(future.response.status, 201, JSON.stringify(future.data));
  const updated = await request('/financeiro/regras-comissao/' + future.data.id, { method: 'PATCH', token: tokenA, body: { percentage: 9 } });
  assert.equal(updated.response.status, 200);
  assert.equal(Number(updated.data.percentage), 9);
});

test('commission closure counts only paid revenue, snapshots the applied rate and prevents duplicates', async () => {
  const me = (await request('/auth/me', { token: tokenA })).data.user;
  const todayResult = await db.query("SELECT (NOW() AT TIME ZONE 'America/Recife')::date::text AS today");
  const today = todayResult.rows[0].today;
  const paidId = 'finance-paid-' + Date.now();
  const pendingId = 'finance-pending-' + Date.now();
  await db.query(
    "INSERT INTO transactions (id,tenant_id,type,amount_cents,status,professional_id,category,incurred_at) VALUES ($1,$2,'receita',10001,'pago',$3,'servico',($4::date::timestamp AT TIME ZONE 'America/Recife') + INTERVAL '12 hours'), ($5,$2,'receita',90000,'pendente',$3,'servico',($4::date::timestamp AT TIME ZONE 'America/Recife') + INTERVAL '13 hours')",
    [paidId, tenantA.id, me.providerId, today, pendingId]
  );
  const close = await request('/financeiro/fechamentos-comissao', { method: 'POST', token: tokenA, body: {
    professionalId: me.providerId, periodStart: today, periodEnd: today
  }});
  assert.equal(close.response.status, 201, JSON.stringify(close.data));
  assert.equal(close.data.revenueTotalCents, 10001);
  assert.equal(close.data.revenueCount, 1);
  assert.equal(close.data.commissionTotalCents, 500);
  const expense = await db.query("SELECT type,status,amount_cents,category FROM transactions WHERE id=$1", [close.data.transactionId]);
  assert.equal(expense.rowCount, 1);
  assert.equal(expense.rows[0].type, 'despesa');
  assert.equal(expense.rows[0].status, 'pendente');
  assert.equal(Number(expense.rows[0].amount_cents), 500);
  assert.equal(expense.rows[0].category, 'comissao');
  const item = await db.query('SELECT revenue_transaction_id,commission_percentage,commission_amount_cents FROM commission_closure_items WHERE closure_id=$1', [close.data.id]);
  assert.equal(item.rowCount, 1);
  assert.equal(item.rows[0].revenue_transaction_id, paidId);
  assert.equal(Number(item.rows[0].commission_percentage), 5);
  assert.equal(Number(item.rows[0].commission_amount_cents), 500);
  const duplicate = await request('/financeiro/fechamentos-comissao', { method: 'POST', token: tokenA, body: {
    professionalId: me.providerId, periodStart: today, periodEnd: today
  }});
  assert.equal(duplicate.response.status, 409);
});


test('commission preview is read-only and rejects stale totals before closing', async () => {
  const me = (await request('/auth/me', { token: tokenB })).data.user;
  const todayResult = await db.query("SELECT (NOW() AT TIME ZONE 'America/Recife')::date::text AS today");
  const today = todayResult.rows[0].today;
  await db.query('UPDATE providers SET commission_default=10 WHERE id=$1 AND tenant_id=$2', [me.providerId, tenantB.id]);
  const firstId = 'finance-preview-first-' + Date.now();
  const secondId = 'finance-preview-second-' + Date.now();
  await db.query(
    "INSERT INTO transactions (id,tenant_id,type,amount_cents,status,professional_id,category,incurred_at) VALUES ($1,$2,'receita',10000,'pago',$3,'servico',NOW() - INTERVAL '2 minutes')",
    [firstId, tenantB.id, me.providerId]
  );
  const query = `?professionalId=${encodeURIComponent(me.providerId)}&periodStart=${today}&periodEnd=${today}`;
  const preview = await request('/financeiro/fechamentos-comissao/previa' + query, { token: tokenB });
  assert.equal(preview.response.status, 200, JSON.stringify(preview.data));
  assert.equal(preview.data.revenueCount, 1);
  assert.equal(Number(preview.data.revenueTotalCents), 10000);
  assert.equal(Number(preview.data.commissionTotalCents), 1000);
  const readOnly = await db.query('SELECT COUNT(*)::int AS count FROM commission_closures WHERE tenant_id=$1 AND professional_id=$2', [tenantB.id, me.providerId]);
  assert.equal(readOnly.rows[0].count, 0);

  await db.query(
    "INSERT INTO transactions (id,tenant_id,type,amount_cents,status,professional_id,category,incurred_at) VALUES ($1,$2,'receita',5000,'pago',$3,'servico',NOW() - INTERVAL '1 minute')",
    [secondId, tenantB.id, me.providerId]
  );
  const stale = await request('/financeiro/fechamentos-comissao', { method: 'POST', token: tokenB, body: {
    professionalId: me.providerId, periodStart: today, periodEnd: today,
    expectedRevenueTotalCents: 10000, expectedCommissionTotalCents: 1000
  }});
  assert.equal(stale.response.status, 409);
  assert.match(stale.data.error, /mudaram desde a prévia/);

  const refreshed = await request('/financeiro/fechamentos-comissao/previa' + query, { token: tokenB });
  assert.equal(refreshed.response.status, 200, JSON.stringify(refreshed.data));
  assert.equal(refreshed.data.revenueCount, 2);
  assert.equal(Number(refreshed.data.revenueTotalCents), 15000);
  assert.equal(Number(refreshed.data.commissionTotalCents), 1500);
  const closed = await request('/financeiro/fechamentos-comissao', { method: 'POST', token: tokenB, body: {
    professionalId: me.providerId, periodStart: today, periodEnd: today,
    expectedRevenueTotalCents: 15000, expectedCommissionTotalCents: 1500
  }});
  assert.equal(closed.response.status, 201, JSON.stringify(closed.data));
  assert.equal(closed.data.revenueTotalCents, 15000);
  assert.equal(closed.data.commissionTotalCents, 1500);
});

test('client accounts cannot access tenant financial administration', async () => {
  const registered = await request('/auth/register', { method: 'POST', body: {
    email: 'finance-client-' + Date.now() + '@example.test', name: 'Finance Client',
    password: 'Finance-Client-Password-2026!'
  }});
  assert.equal(registered.response.status, 201);
  const denied = await request('/financeiro/profissionais', { token: registered.data.token });
  assert.equal(denied.response.status, 403);
  assert.notEqual(tenantA.id, tenantB.id);
});
