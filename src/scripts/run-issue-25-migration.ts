import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pool } from '../lib/db.js';

const MIGRATION_ID = '20261228_issue25_automatic_revenue';
const LOCK_ID = 2026122801;
const DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'migrations');

async function run(direction: 'up' | 'down') {
  const sql = await fs.readFile(path.join(DIR, `${MIGRATION_ID}.${direction}.sql`), 'utf8');
  const client = await pool.connect();
  try {
    await client.query('SELECT pg_advisory_lock($1)', [LOCK_ID]);
    await client.query('BEGIN');
    await client.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
      id TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`);
    const applied = await client.query('SELECT id FROM schema_migrations WHERE id=$1', [MIGRATION_ID]);
    if (direction === 'up' && !applied.rowCount) {
      await client.query(sql);
      await client.query('INSERT INTO schema_migrations (id) VALUES ($1)', [MIGRATION_ID]);
    } else if (direction === 'down' && applied.rowCount) {
      await client.query(sql);
      await client.query('DELETE FROM schema_migrations WHERE id=$1', [MIGRATION_ID]);
    } else {
      console.log(`Migration ${MIGRATION_ID} already in requested state.`);
    }
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    try { await client.query('SELECT pg_advisory_unlock($1)', [LOCK_ID]); }
    finally { client.release(); await pool.end(); }
  }
}

const direction = process.argv[2];
if (direction !== 'up' && direction !== 'down') {
  console.error('Usage: tsx src/scripts/run-issue-25-migration.ts <up|down>');
  process.exitCode = 1;
} else {
  run(direction).catch(error => {
    console.error('Issue #25 migration failed:', error);
    process.exitCode = 1;
  });
}
