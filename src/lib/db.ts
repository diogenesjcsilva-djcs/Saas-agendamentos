import pg from 'pg';
import dotenv from 'dotenv';

import fs from 'fs';
import path from 'path';
import { normalizeDatabaseConnectionString } from './db-config.js';

// Load .env first, then override with .env.local if it exists
dotenv.config();
const envLocalPath = path.join(process.cwd(), '.env.local');
if (fs.existsSync(envLocalPath)) {
  try {
    const envLocal = dotenv.parse(fs.readFileSync(envLocalPath));
    for (const k in envLocal) {
      process.env[k] = envLocal[k];
    }
  } catch (e) {
    console.error("Error loading .env.local:", e);
  }
}

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  console.error("CRITICAL: DATABASE_URL environment variable is missing!");
}

export const pool = new pg.Pool({
  // TLS behavior is controlled below, not by legacy sslmode URL aliases.
  connectionString: connectionString
    ? normalizeDatabaseConnectionString(connectionString)
    : undefined,
  // Require certificate validation to prevent accepting an impostor database server.
  // Neon uses publicly trusted TLS certificates; local PostgreSQL setups can configure
  // their own trusted CA rather than disabling verification in application code.
  // Local/test PostgreSQL containers do not require TLS. Production keeps TLS
  // certificate validation enabled unless an explicit non-production override is set.
  ssl: process.env.DATABASE_SSL === 'false'
    ? false
    : { rejectUnauthorized: true }
});

export async function query<T = any>(text: string, params?: any[]): Promise<T[]> {
  if (!process.env.DATABASE_URL) {
    throw new Error("DATABASE_URL environment variable is missing in the serverless environment!");
  }
  const start = Date.now();
  const res = await pool.query(text, params);
  const duration = Date.now() - start;
  
  if (process.env.NODE_ENV !== 'production') {
    console.log('Executed query:', { text, duration, rows: res.rowCount });
  }
  return res.rows;
}
