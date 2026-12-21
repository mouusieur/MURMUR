import express, { type Express } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import type { Db } from '../db/database.js';
import type { InferenceQueue } from '../models/inferenceQueue.js';
import type { ModelProvider } from '../models/types.js';
import type { AgentScheduler } from '../runtime/scheduler.js';
import { createAdminRouter } from './routes/admin.js';
import { createPublicRouter } from './routes/public.js';

export interface AppDependencies {
  db: Db;
  scheduler: AgentScheduler;
  queue: InferenceQueue;
  getProvider: (kind: 'local_openai' | 'fake') => ModelProvider;
  webDistDir?: string;
}

export function createApp(deps: AppDependencies): Express {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '1mb' }));

  app.use('/api', createPublicRouter(deps.db));
  app.use(
    '/api/admin',
    createAdminRouter({
      db: deps.db,
      scheduler: deps.scheduler,
      queue: deps.queue,
      getProvider: deps.getProvider,
    }),
  );

  // Serve built SPA in production / single-command launch
  const webDist = deps.webDistDir ?? path.resolve(process.cwd(), 'dist', 'web');
  if (fs.existsSync(webDist)) {
    app.use(express.static(webDist));
    app.get('*', (req, res, next) => {
      if (req.path.startsWith('/api')) return next();
      res.sendFile(path.join(webDist, 'index.html'));
    });
  } else {
    app.get('/', (_req, res) => {
      res.type('text/plain').send('MURMUR API active. Lancez `npm run build` ou `npm run dev` pour l’interface web.');
    });
  }

  return app;
}
