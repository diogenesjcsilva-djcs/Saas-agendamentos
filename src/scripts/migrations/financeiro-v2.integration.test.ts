import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';

const url = process.env.TEST_DATABASE_URL;
const skip = !url;
const client = url ? new pg.Client({ connectionString: url, ssl: process.env.TEST_DATABASE_SSL === 'false' ? false : { rejectUnauthorized: true } }) : null;
before(async () => { if (client) await client.connect(); });
after(async () => { if (client) await client.end(); });

test('financeiro v2 has admin and auditable commission closure schema', { skip }, async () => {
  assert.ok(client);
  const tables = await client.query(`SELECT to_regclass('public.commission_closures') AS closures,
    to_regclass('public.commission_closure_items') AS items`);
  assert.ok(tables.rows[0].closures);
  assert.ok(tables.rows[0].items);
  const admin = await client.query(`SELECT column_name FROM information_schema.columns
    WHERE table_schema='public' AND table_name='users' AND column_name='is_tenant_admin'`);
  assert.equal(admin.rowCount, 1);
  const unique = await client.query(`SELECT COUNT(*)::int AS count FROM pg_constraint
    WHERE conrelid='public.commission_closure_items'::regclass
      AND contype='u' AND pg_get_constraintdef(oid)='UNIQUE (revenue_transaction_id)'`);
  assert.equal(unique.rows[0].count, 1);
});
