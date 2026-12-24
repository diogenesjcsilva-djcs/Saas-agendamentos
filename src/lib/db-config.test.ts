import assert from 'node:assert/strict';
import test from 'node:test';
import {
  normalizeDatabaseConnectionString,
  shouldDisableDatabaseSsl
} from './db-config.js';

test('removes legacy sslmode=require while preserving other connection parameters', () => {
  const input = 'postgresql://user:pass@host.example/db?sslmode=require&application_name=useagendeai';
  const parsed = new URL(normalizeDatabaseConnectionString(input));
  assert.equal(parsed.searchParams.has('sslmode'), false);
  assert.equal(parsed.searchParams.get('application_name'), 'useagendeai');
  assert.equal(parsed.hostname, 'host.example');
  assert.equal(parsed.pathname, '/db');
});

test('removes prefer and verify-ca aliases so TLS policy remains explicit in pg.Pool', () => {
  for (const mode of ['prefer', 'verify-ca']) {
    const result = normalizeDatabaseConnectionString(`postgres://user:pass@host.example/db?sslmode=${mode}`);
    assert.equal(new URL(result).searchParams.has('sslmode'), false);
  }
});

test('does not mutate the caller input', () => {
  const input = 'postgres://user:pass@host.example/db?sslmode=require';
  normalizeDatabaseConnectionString(input);
  assert.equal(new URL(input).searchParams.get('sslmode'), 'require');
});

test('rejects non-PostgreSQL connection URLs', () => {
  assert.throws(() => normalizeDatabaseConnectionString('https://example.com/database'), /postgres or postgresql protocol/);
});

test('never disables PostgreSQL TLS in production, even when DATABASE_SSL=false', () => {
  assert.equal(shouldDisableDatabaseSsl('production', 'false'), false);
});

test('allows explicit TLS opt-out only outside production', () => {
  assert.equal(shouldDisableDatabaseSsl('test', 'false'), true);
  assert.equal(shouldDisableDatabaseSsl('development', 'false'), true);
  assert.equal(shouldDisableDatabaseSsl('production', 'true'), false);
  assert.equal(shouldDisableDatabaseSsl('production', undefined), false);
});
