import express from 'express';
import apiRouter from '../src/lib/api-routes.js';

const app = express();
app.disable('x-powered-by');
// Trust the single managed ingress proxy used by the Vercel deployment.
app.set('trust proxy', 1);

// Keep API responses protected consistently with the standalone server.
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('X-XSS-Protection', '1; mode=block');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  next();
});

app.use(express.json({ limit: '1mb' }));

// Mount the API Router under /api
app.use('/api', apiRouter);

// Export the app as the default handler for Vercel Serverless Functions
export default app;
