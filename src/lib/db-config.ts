/**
 * Removes pg-connection-string's legacy sslmode aliases from DATABASE_URL.
 * The application configures TLS explicitly in pg.Pool so production can enforce
 * certificate validation and local tests can opt out through DATABASE_SSL=false.
 */
export function normalizeDatabaseConnectionString(connectionString: string): string {
  const url = new URL(connectionString);

  if (url.protocol !== 'postgres:' && url.protocol !== 'postgresql:') {
    throw new TypeError('DATABASE_URL must use the postgres or postgresql protocol.');
  }

  url.searchParams.delete('sslmode');
  return url.toString();
}
