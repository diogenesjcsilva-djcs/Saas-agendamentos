import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pool } from '../lib/db';

const MIGRATION_ID = '20261222_financeiro_v1';
const MIGRATIONS_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'migrations');

async function run(direction: 'up' | 'down') {
  const sqlFile = path.join(MIGRATIONS_DIR, `${MIGRATION_ID}.${direction}.sql`);
  const sql = await fs.readFile(sqlFile, 'utf8');
  const client = await pool.connect();

  try {
    await client.query('SELECT pg_advisory_lock($1)', [2026122201]);
    await client.query('BEGIN');
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        id TEXT PRIMARY KEY,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);

    const applied = await client.query(
      'SELECT id FROM schema_migrations WHERE id = $1',
      [MIGRATION_ID]
    );

    if (direction === 'up' && applied.rowCount) {
      console.log(`Migration ${MIGRATION_ID} already applied.`);
    } else if (direction === 'down' && !applied.rowCount) {
      console.log(`Migration ${MIGRATION_ID} is not applied.`);
    } else {
      await client.query(sql);
      if (direction === 'up') {
        await client.query('INSERT INTO schema_migrations (id) VALUES ($1)', [MIGRATION_ID]);
      } else {
        await client.query('DELETE FROM schema_migrations WHERE id = $1', [MIGRATION_ID]);
      }
      console.log(`Migration ${MIGRATION_ID} ${direction} completed.`);
    }

    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    try {
      await client.query('SELECT pg_advisory_unlock($1)', [2026122201]);
    } finally {
      client.release();
      await pool.end();
    }
  }
}

const direction = process.argv[2];
if (direction !== 'up' && direction !== 'down') {
  console.error('Usage: tsx src/scripts/run-migration.ts <up|down>');
  process.exitCode = 1;
} else {
  run(direction).catch((error) => {
    console.error('Migration failed:', error);
    process.exitCode = 1;
  });
}
