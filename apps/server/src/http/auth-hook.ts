import type { FastifyInstance, FastifyRequest } from 'fastify';
import { SESSION_COOKIE } from '../auth/sessions.js';
import type { AppContext } from '../context.js';
import { forbidden, unauthorized } from './errors.js';

declare module 'fastify' {
  interface FastifyRequest {
    userId: number | null;
  }
}

const MUTATING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

export function registerAuthHook(app: FastifyInstance, ctx: AppContext): void {
  app.decorateRequest('userId', null);

  app.addHook('onRequest', async (req) => {
    // A API pública v1 usa só token Bearer (sem cookie, então sem CSRF):
    // uma sessão de navegador nunca vale lá.
    if (req.url === '/v1' || req.url.startsWith('/v1/') || req.url.startsWith('/v1?')) return;
    // Defesa em profundidade contra CSRF (o cookie já é SameSite=Lax):
    // requisições que alteram estado precisam vir da origem do app.
    if (MUTATING.has(req.method)) {
      const origin = req.headers.origin;
      if (origin && origin !== ctx.config.WEB_ORIGIN && !sameHost(origin, req.headers.host)) {
        throw forbidden('Origem não permitida');
      }
    }
    req.userId = await ctx.sessions.resolve(req.cookies[SESSION_COOKIE]);
  });
}

function sameHost(origin: string, host: string | undefined): boolean {
  try {
    return !!host && new URL(origin).host === host;
  } catch {
    return false;
  }
}

export function requireUser(req: FastifyRequest): number {
  if (req.userId === null) throw unauthorized();
  return req.userId;
}
