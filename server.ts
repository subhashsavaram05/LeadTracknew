import express from 'express';
import path from 'node:path';
import fs from 'node:fs';
import dotenv from 'dotenv';
import { apiRouter } from './src/server/routes.ts';
import { memoryRouter } from './src/server/memory-router.ts';
import { createPool } from './src/db/index.ts';

dotenv.config();

const app = express();
const PORT = Number(process.env['PORT'] ?? 3000);
const isProduction = process.env['NODE_ENV'] === 'production';

app.set('trust proxy', 1);
app.disable('x-powered-by');
app.use(express.json({ limit: '2mb' }));

// Security headers for iframe-compatible SaaS PWA
app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  next();
});

async function isDatabaseReachable(): Promise<boolean> {
  if (!process.env['SQL_HOST'] || !process.env['SQL_DB_NAME']) return false;
  try {
    const pool = createPool();
    await Promise.race([
      pool.query('SELECT 1 FROM users LIMIT 1'),
      new Promise((_, reject) => setTimeout(() => reject(new Error('DB probe timeout')), 1500)),
    ]);
    return true;
  } catch {
    return false;
  }
}

async function start() {
  const dbReady = await isDatabaseReachable();
  if (dbReady) {
    app.use('/api', apiRouter);
  } else {
    console.warn('[AI Studio] PostgreSQL not connected — using in-memory demo store (data resets on restart). Provision Cloud SQL to persist data.');
    app.use('/api', memoryRouter);
  }

  // API 404 handler (prevent returning HTML for unknown /api/* paths)
  app.use('/api/*', (_req, res) => {
    res.status(404).json({ error: 'API endpoint not found.' });
  });
  if (!isProduction) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: false,
        watch: null,
      },
      appType: 'spa',
    });

    // When HMR is disabled in the hosted preview proxy, Vite 8's /@vite/client
    // still attempts a WebSocket handshake that immediately fails with
    // "WebSocket closed without opened." Short-circuit only connect() while
    // preserving all module exports (updateStyle, createHotContext, etc.).
    app.get('/@vite/client', async (_req, res, next) => {
      try {
        const result = await vite.transformRequest('/@vite/client');
        if (!result) {
          next();
          return;
        }
        const code = result.code
          .replace(
            /async\s+connect\s*\(\s*handlers\s*\)\s*\{/,
            'async connect() { return;',
          )
          .replace(
            /wsTransport\.send\s*\(\s*data\s*\)\s*;/,
            'return;',
          )
          .replace(
            /await\s+wsTransport\.disconnect\s*\(\s*\)\s*;/,
            'return;',
          );
        res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
        res.setHeader('Cache-Control', 'no-cache');
        res.send(code);
      } catch (err) {
        next(err);
      }
    });

    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir, { index: false }));
    app.get('*', (_req, res) => {
      const indexFile = path.join(distDir, 'index.html');
      if (fs.existsSync(indexFile)) {
        res.sendFile(indexFile);
      } else {
        res.status(404).send('Build output not found. Run npm run build first.');
      }
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`LeadTrack server listening on http://0.0.0.0:${PORT} (${isProduction ? 'production' : 'development'})`);
  });
}

start().catch((err) => {
  console.error('Failed to start LeadTrack server:', err);
  process.exit(1);
});
