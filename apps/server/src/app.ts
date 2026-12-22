import cookie from '@fastify/cookie';
import cors from '@fastify/cors';
import multipart from '@fastify/multipart';
import Fastify, { type FastifyInstance } from 'fastify';
import { MAX_ASSET_BYTES } from '@vttrpg/shared';
import type { AppContext } from './context.js';
import { registerAssetRoutes } from './http/asset-routes.js';
import { registerAuthHook } from './http/auth-hook.js';
import { registerAuthRoutes } from './http/auth-routes.js';
import { registerCampaignRoutes } from './http/campaign-routes.js';
import { registerErrorHandler } from './http/errors.js';
import { registerInviteRoutes } from './http/invite-routes.js';
import { registerPackRoutes } from './http/pack-routes.js';
import { registerPackageRoutes } from './http/package-routes.js';
import { registerTransferRoutes } from './http/transfer-routes.js';
import { registerSystemRoutes } from './http/system-routes.js';
import { registerModuleRoutes } from './http/module-routes.js';
import { registerTokenRoutes } from './http/token-routes.js';
import { registerV1Routes } from './http/v1-routes.js';
import { registerHealthRoutes } from './routes/health.js';

export const VERSION = '0.1.0';

export async function buildApp(ctx: AppContext): Promise<FastifyInstance> {
  const { config } = ctx;
  const app = Fastify({
    logger:
      config.NODE_ENV === 'development'
        ? { level: config.LOG_LEVEL, transport: { target: 'pino-pretty' } }
        : { level: config.LOG_LEVEL },
    // Atrás de proxy reverso (Caddy/nginx) o IP real vem do X-Forwarded-For.
    trustProxy: config.NODE_ENV === 'production',
  });

  registerErrorHandler(app);
  await app.register(cors, { origin: config.WEB_ORIGIN, credentials: true });
  await app.register(cookie);
  await app.register(multipart, { limits: { fileSize: MAX_ASSET_BYTES, files: 1 } });
  registerAuthHook(app, ctx);

  registerHealthRoutes(app, { db: ctx.db, redis: ctx.redis, version: VERSION });
  registerAuthRoutes(app, ctx);
  registerCampaignRoutes(app, ctx);
  registerInviteRoutes(app, ctx);
  registerAssetRoutes(app, ctx);
  registerSystemRoutes(app, ctx);
  registerPackRoutes(app, ctx);
  registerPackageRoutes(app, ctx);
  registerTransferRoutes(app, ctx);
  registerModuleRoutes(app, ctx);
  registerTokenRoutes(app, ctx);
  registerV1Routes(app, ctx);

  return app;
}
