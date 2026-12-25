import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { createHash, randomUUID } from 'node:crypto';

const baseUrl = process.env.TEST_BASE_URL || 'http://127.0.0.1:3000/api';
const db = new pg.Client({
  connectionString: process.env.TEST_DATABASE_URL || process.env.DATABASE_URL,
  ssl: process.env.TEST_DATABASE_SSL === 'false' || process.env.DATABASE_SSL === 'false' ? false : { rejectUnauthorized: true }
});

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

async function createTenant(label, suffix) {
  const result = await request('/tenants', { method: 'POST', body: {
    name: 'Invite test ' + label,
    slug: 'invite-test-' + label + '-' + suffix,
    description: 'Isolated professional invitation integration test',
    themeColor: 'indigo',
    ownerName: 'Invite Owner ' + label,
    email: `invite-owner-${label}-${suffix}@example.test`,
    password: 'Invite-Integration-Password-2026!'
  }});
  assert.equal(result.response.status, 201, JSON.stringify(result.data));
  return result.data;
}

async function createProfessional(token, label, suffix) {
  const result = await request('/financeiro/profissionais', { method: 'POST', token, body: {
    name: 'Invite Professional ' + label,
    email: `invite-professional-${label}-${suffix}@example.test`,
    timeZone: 'America/Recife',
    commissionDefault: 0
  }});
  assert.equal(result.response.status, 201, JSON.stringify(result.data));
  return result.data;
}

async function seedInvite({ tenantId, providerId, creatorId, email, token, expiry = "NOW()+INTERVAL '1 hour'", createdAt = 'NOW()', revoked = false }) {
  const tokenHash = createHash('sha256').update(token).digest('hex');
  await db.query(
    `INSERT INTO professional_access_invites
      (id,tenant_id,provider_id,email,token_hash,expires_at,created_at,revoked_at,created_by_user_id)
     VALUES ($1,$2,$3,$4,$5,${expiry},${createdAt},${revoked ? 'NOW()' : 'NULL'},$6)`,
    ['invite-' + randomUUID(), tenantId, providerId, email, tokenHash, creatorId]
  );
}

before(async () => { await db.connect(); });
after(async () => { await db.end(); });

test('professional invitation activates a tenant-bound account once and blocks inactive professionals', async () => {
  const suffix = randomUUID();
  const tenantA = await createTenant('alpha', suffix);
  const tenantB = await createTenant('beta', suffix);
  const ownerA = (await request('/auth/me', { token: tenantA.token })).data.user;
  const professional = await createProfessional(tenantA.token, 'alpha', suffix);

  const crossTenantInvite = await request(`/financeiro/profissionais/${professional.id}/convite`, {
    method: 'POST', token: tenantB.token
  });
  assert.equal(crossTenantInvite.response.status, 404, JSON.stringify(crossTenantInvite.data));

  const unavailableMailer = await request(`/financeiro/profissionais/${professional.id}/convite`, {
    method: 'POST', token: tenantA.token
  });
  assert.equal(unavailableMailer.response.status, 503, JSON.stringify(unavailableMailer.data));
  const afterFailedDelivery = await request('/financeiro/profissionais', { token: tenantA.token });
  assert.equal(afterFailedDelivery.data.find(item => item.id === professional.id).accessStatus, 'revoked');

  const token = randomUUID().replace(/-/g, '') + randomUUID().replace(/-/g, '').slice(0, 8);
  await seedInvite({
    tenantId: tenantA.tenant.id,
    providerId: professional.id,
    creatorId: ownerA.userId,
    email: professional.email,
    token
  });

  const accepted = await request('/auth/accept-professional-invite', {
    method: 'POST', body: { token, password: 'Professional-Own-Password-2026!' }
  });
  assert.equal(accepted.response.status, 201, JSON.stringify(accepted.data));
  assert.equal(accepted.data.user.role, 'provider');
  assert.equal(accepted.data.user.tenantId, tenantA.tenant.id);
  assert.equal(accepted.data.user.providerId, professional.id);

  const profile = await request('/auth/me', { token: accepted.data.token });
  assert.equal(profile.response.status, 200);
  assert.equal(profile.data.user.isTenantAdmin, false);

  const replay = await request('/auth/accept-professional-invite', {
    method: 'POST', body: { token, password: 'Another-Professional-Password-2026!' }
  });
  assert.equal(replay.response.status, 400);

  const login = await request('/auth/login', {
    method: 'POST',
    body: { email: professional.email, password: 'Professional-Own-Password-2026!' }
  });
  assert.equal(login.response.status, 200, JSON.stringify(login.data));

  const expiredProfessional = await createProfessional(tenantA.token, 'expired', suffix);
  const expiredToken = randomUUID().replace(/-/g, '') + randomUUID().replace(/-/g, '').slice(0, 8);
  await seedInvite({
    tenantId: tenantA.tenant.id, providerId: expiredProfessional.id, creatorId: ownerA.userId,
    email: expiredProfessional.email, token: expiredToken, expiry: "NOW()-INTERVAL '1 hour'", createdAt: "NOW()-INTERVAL '2 hours'"
  });
  const expired = await request('/auth/accept-professional-invite', {
    method: 'POST', body: { token: expiredToken, password: 'Professional-Own-Password-2026!' }
  });
  assert.equal(expired.response.status, 400);

  const revokedProfessional = await createProfessional(tenantA.token, 'revoked', suffix);
  const revokedToken = randomUUID().replace(/-/g, '') + randomUUID().replace(/-/g, '').slice(0, 8);
  await seedInvite({
    tenantId: tenantA.tenant.id, providerId: revokedProfessional.id, creatorId: ownerA.userId,
    email: revokedProfessional.email, token: revokedToken, revoked: true
  });
  const revoked = await request('/auth/accept-professional-invite', {
    method: 'POST', body: { token: revokedToken, password: 'Professional-Own-Password-2026!' }
  });
  assert.equal(revoked.response.status, 400);

  const disabled = await request('/financeiro/profissionais/' + professional.id, {
    method: 'DELETE', token: tenantA.token
  });
  assert.equal(disabled.response.status, 200, JSON.stringify(disabled.data));
  const oldSession = await request('/auth/me', { token: accepted.data.token });
  assert.equal(oldSession.response.status, 403);
  const disabledLogin = await request('/auth/login', {
    method: 'POST',
    body: { email: professional.email, password: 'Professional-Own-Password-2026!' }
  });
  assert.equal(disabledLogin.response.status, 403);
});
