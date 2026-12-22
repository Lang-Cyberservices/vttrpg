import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { CreateApiTokenSchema } from '@vttrpg/shared';
import type { AppContext } from '../context.js';
import { createToken, listTokens, revokeToken } from '../services/api-tokens.js';
import { requireUser } from './auth-hook.js';
import { parse } from './errors.js';

/** Tokens da API pública da própria conta (só pela sessão do navegador). */
export function registerTokenRoutes(app: FastifyInstance, ctx: AppContext): void {
  app.get('/me/tokens', async (req) => listTokens(ctx, requireUser(req)));

  app.post('/me/tokens', async (req, reply) => {
    const userId = requireUser(req);
    const input = parse(CreateApiTokenSchema, req.body);
    reply.code(201);
    return createToken(ctx, userId, input);
  });

  app.delete('/me/tokens/:id', async (req, reply) => {
    const userId = requireUser(req);
    const { id } = parse(z.object({ id: z.coerce.number().int().positive() }), req.params);
    await revokeToken(ctx, userId, id);
    return reply.code(204).send();
  });
}
