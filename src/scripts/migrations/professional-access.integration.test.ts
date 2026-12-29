import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { createHash, randomUUID } from 'node:crypto';

const url = process.env.TEST_DATABASE_URL;
const skip = !url;
const client = url ? new pg.Client({
  connectionString: url,
  ssl: process.env.TEST_DATABASE_SSL === 'false' ? false : { rejectUnauthorized: true }
}) : null;

before(async () => { if (client) await client.connect(); });
after(async () => { if (client) await client.end(); });

async function expectRejectedInSavepoint(label: string, operation: () => Promise<unknown>, pattern: RegExp) {
  assert.ok(client);
  await client.query(`SAVEPOINT ${label}`);
  try {
    await assert.rejects(operation, pattern);
  } finally {
    await client.query(`ROLLBACK TO SAVEPOINT ${label}`);
    await client.query(`RELEASE SAVEPOINT ${label}`);
  }
}

test('professional access invitation schema enforces tenant ownership and one account per provider', { skip }, async () => {
  assert.ok(client);
  const schema = await client.query(`SELECT to_regclass('public.professional_access_invites') AS invites`);
  assert.ok(schema.rows[0].invites, 'apply professional access migration before running this test');

  await client.query('BEGIN');
  const suffix = randomUUID();
  const tenantId = `invite-tenant-${suffix}`;
  const otherTenantId = `invite-other-tenant-${suffix}`;
  const providerId = `invite-provider-${suffix}`;
  const otherProviderId = `invite-other-provider-${suffix}`;
  const adminId = `invite-admin-${suffix}`;
  const otherAdminId = `invite-other-admin-${suffix}`;
  const inviteId = `invite-${suffix}`;
  const token = randomUUID().replace(/-/g, '').padEnd(64, '0');
  const tokenHash = createHash('sha256').update(token).digest('hex');

  try {
    await client.query('INSERT INTO tenants (id,name,slug) VALUES ($1,$2,$3),($4,$5,$6)', [
      tenantId, 'Invite tenant', `invite-${suffix}`,
      otherTenantId, 'Other invite tenant', `other-invite-${suffix}`
    ]);
    await client.query('INSERT INTO providers (id,tenant_id,name,email) VALUES ($1,$2,$3,$4),($5,$6,$7,$8)', [
      providerId, tenantId, 'Invite provider', `provider-${suffix}@example.test`,
      otherProviderId, otherTenantId, 'Other provider', `other-provider-${suffix}@example.test`
    ]);
    await client.query(`INSERT INTO users (id,email,password_hash,name,role,tenant_id,provider_id,is_tenant_admin)
      VALUES ($1,$2,'not-used','Invite admin','provider',$3,$4,TRUE),
             ($5,$6,'not-used','Other admin','provider',$7,$8,TRUE)`, [
      adminId, `admin-${suffix}@example.test`, tenantId, providerId,
      otherAdminId, `other-admin-${suffix}@example.test`, otherTenantId, otherProviderId
    ]);

    await client.query(`INSERT INTO professional_access_invites
      (id,tenant_id,provider_id,email,token_hash,expires_at,created_by_user_id)
      VALUES ($1,$2,$3,$4,$5,NOW()+INTERVAL '1 hour',$6)`, [
      inviteId, tenantId, providerId, `provider-${suffix}@example.test`, tokenHash, adminId
    ]);

    await expectRejectedInSavepoint('wrong_invite_tenant', () => client!.query(
      `INSERT INTO professional_access_invites
        (id,tenant_id,provider_id,email,token_hash,expires_at,created_by_user_id)
        VALUES ($1,$2,$3,$4,$5,NOW()+INTERVAL '1 hour',$6)`,
      [
        `bad-${suffix}`, otherTenantId, providerId, `provider-${suffix}@example.test`,
        createHash('sha256').update(randomUUID()).digest('hex'), otherAdminId
      ]
    ), /professional_access_invites_provider_tenant_fkey|foreign key/i);

    await expectRejectedInSavepoint('duplicate_provider_user', () => client!.query(
      'INSERT INTO users (id,email,password_hash,name,role,tenant_id,provider_id) VALUES ($1,$2,$3,$4,$5,$6,$7)',
      [
        `duplicate-user-${suffix}`, `duplicate-${suffix}@example.test`, 'not-used',
        'Duplicate provider account', 'provider', tenantId, providerId
      ]
    ), /users_provider_id_unique_idx|duplicate key/i);

    const stored = await client.query('SELECT token_hash FROM professional_access_invites WHERE id=$1', [inviteId]);
    assert.equal(stored.rows[0].token_hash.trim(), tokenHash);
    assert.notEqual(stored.rows[0].token_hash.trim(), token, 'only the token hash is stored');
  } finally {
    await client.query('ROLLBACK');
  }
});
