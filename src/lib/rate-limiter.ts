import { createHash } from 'node:crypto';
import { Request, Response, NextFunction } from 'express';
import { query } from './db.js';

/** PostgreSQL-backed atomic fixed-window limiter shared by every app instance. */
export function createRateLimiter(windowMs = 60 * 1000, maxRequests = 20, message = 'Muitas requisições. Aguarde antes de tentar novamente.', scope = 'default') {
  let cleanupCounter = 0;
  return async (req: Request, res: Response, next: NextFunction) => {
    const clientIp = req.ip || req.socket.remoteAddress || 'unknown-ip';
    const key = createHash('sha256').update(scope + ':' + clientIp).digest('hex');
    try {
      const rows = await query<{ requestCount: number; windowStartedAt: Date | string }>(
        `INSERT INTO rate_limit_counters (key, window_started_at, request_count)
         VALUES ($1, NOW(), 1)
         ON CONFLICT (key) DO UPDATE SET
           request_count = CASE WHEN rate_limit_counters.window_started_at <= NOW() - ($2::double precision * INTERVAL '1 millisecond') THEN 1 ELSE rate_limit_counters.request_count + 1 END,
           window_started_at = CASE WHEN rate_limit_counters.window_started_at <= NOW() - ($2::double precision * INTERVAL '1 millisecond') THEN NOW() ELSE rate_limit_counters.window_started_at END
         RETURNING request_count AS "requestCount", window_started_at AS "windowStartedAt"`,
        [key, windowMs]
      );
      const record = rows[0];
      if (!record) throw new Error('Rate-limit counter was not returned.');
      if (Number(record.requestCount) > maxRequests) {
        const retryAfter = Math.max(1, Math.ceil((new Date(record.windowStartedAt).getTime() + windowMs - Date.now()) / 1000));
        res.setHeader('Retry-After', retryAfter);
        return res.status(429).json({ error: 'rate_limit_exceeded', message, retryAfter });
      }
      cleanupCounter += 1;
      if (cleanupCounter % 100 === 0) {
        void query(`DELETE FROM rate_limit_counters WHERE window_started_at < NOW() - INTERVAL '1 day'`).catch(() => console.error('Rate-limit counter cleanup failed.'));
      }
      return next();
    } catch {
      console.error('Shared rate limiter unavailable.');
      return res.status(503).json({ error: 'Proteção temporariamente indisponível. Tente novamente.' });
    }
  };
}
