import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';

const baseUrl = process.env.TEST_BASE_URL || 'http://127.0.0.1:3000/api';
const connectionString = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL;
const db = connectionString ? new pg.Client({
  connectionString,
  ssl: process.env.TEST_DATABASE_SSL === 'false' || process.env.DATABASE_SSL === 'false'
    ? false : { rejectUnauthorized: true }
}) : null;
let tenant, token, providerId;

async function request(path, { method = 'GET', token: authToken, body } = {}) {
  const response = await fetch(baseUrl + path, {
    method,
    headers: {
      ...(body ? { 'content-type': 'application/json' } : {}),
      ...(authToken ? { authorization: 'Bearer ' + authToken } : {})
    },
    ...(body ? { body: JSON.stringify(body) } : {})
  });
  const text = await response.text();
  let data;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  return { response, data };
}

async function createBooking(label, status = 'confirmed') {
  const id = 'issue25-' + label + '-' + Date.now() + '-' + Math.random().toString(36).slice(2);
  const startsAt = new Date(Date.now() - 60 * 60 * 1000);
  const endsAt = new Date(startsAt.getTime() + 30 * 60 * 1000);
  await db.query(
    `INSERT INTO bookings
       (id, provider_id, service_id, tenant_id, service_price_cents,
        starts_at, ends_at, client_name, client_email, client_phone, status)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
    [id, providerId, null, tenant.id, 12345, startsAt, endsAt,
      'Issue 25 Test', 'issue25@example.test', '81999990000', status]
  );
  return { id, startsAt };
}

before(async () => {
  if (!db) return;
  await db.connect();
  const created = await request('/tenants', { method: 'POST', body: {
    name: 'Issue 25 Integration', slug: 'issue25-' + Date.now(),
    description: 'Automatic revenue integration test', themeColor: 'indigo',
    ownerName: 'Issue 25 Owner', email: 'issue25-owner-' + Date.now() + '@example.test',
    password: 'Issue-25-Integration-Password!'
  }});
  assert.equal(created.response.status, 201, JSON.stringify(created.data));
  tenant = created.data.tenant;
  token = created.data.token;
  const me = await request('/auth/me', { token });
  providerId = me.data.user.providerId;
});
after(async () => { if (db) await db.end(); });

test('completion creates one pending revenue using the booking price snapshot and appointment instant', { skip: !db }, async () => {
  const booking = await createBooking('complete');
  const completed = await request('/bookings/' + booking.id, { method: 'PATCH', token, body: { status: 'completed' } });
  assert.equal(completed.response.status, 200, JSON.stringify(completed.data));

  const rows = await db.query(
    `SELECT tenant_id, type, amount_cents, status, appointment_id, professional_id,
            incurred_at, (incurred_at AT TIME ZONE 'America/Recife')::date AS local_day
       FROM transactions WHERE appointment_id=$1 AND type='receita'`,
    [booking.id]
  );
  assert.equal(rows.rowCount, 1);
  assert.equal(rows.rows[0].tenant_id, tenant.id);
  assert.equal(rows.rows[0].professional_id, providerId);
  assert.equal(Number(rows.rows[0].amount_cents), 12345);
  assert.equal(rows.rows[0].status, 'pendente');
  assert.equal(rows.rows[0].incurred_at.toISOString(), booking.startsAt.toISOString());
  assert.equal(rows.rows[0].type, 'receita');
});

test('concurrent completion attempts cannot duplicate the revenue', { skip: !db }, async () => {
  const booking = await createBooking('concurrent');
  const attempts = await Promise.all([
    request('/bookings/' + booking.id, { method: 'PATCH', token, body: { status: 'completed' } }),
    request('/bookings/' + booking.id, { method: 'PATCH', token, body: { status: 'completed' } })
  ]);
  assert.equal(attempts.filter(x => x.response.status === 200).length, 1);
  assert.equal(attempts.filter(x => x.response.status === 409).length, 1);
  const count = await db.query(
    "SELECT COUNT(*)::int AS count FROM transactions WHERE appointment_id=$1 AND type='receita'",
    [booking.id]
  );
  assert.equal(count.rows[0].count, 1);
});

test('cancelling a booking cancels any linked revenue transaction', { skip: !db }, async () => {
  const booking = await createBooking('cancel');
  await db.query(
    `INSERT INTO transactions
       (id, tenant_id, type, amount_cents, status, appointment_id,
        professional_id, category, incurred_at)
     VALUES ($1,$2,'receita',12345,'pendente',$3,$4,'servico',$5)`,
    ['issue25-revenue-' + booking.id, tenant.id, booking.id, providerId, booking.startsAt]
  );
  const cancelled = await request('/bookings/' + booking.id, { method: 'PATCH', token, body: { status: 'cancelled' } });
  assert.equal(cancelled.response.status, 200, JSON.stringify(cancelled.data));
  const result = await db.query(
    "SELECT status FROM transactions WHERE appointment_id=$1 AND type='receita'",
    [booking.id]
  );
  assert.equal(result.rowCount, 1);
  assert.equal(result.rows[0].status, 'cancelado');
});
