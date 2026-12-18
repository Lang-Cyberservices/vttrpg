import { eq } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { LoginSchema, RegisterSchema, type UserDto } from '@vttrpg/shared';
import { hashPassword, verifyPassword } from '../auth/password.js';
import { SESSION_COOKIE } from '../auth/sessions.js';
import type { AppContext } from '../context.js';
import { users } from '../db/schema.js';
import { AppError, conflict, forbidden, parse, unauthorized } from './errors.js';
import { requireUser } from './auth-hook.js';

// Hash válido de uma senha qualquer: usado para gastar o mesmo tempo quando o
// e-mail não existe, evitando enumeração de contas por tempo de resposta.
const DUMMY_HASH = await hashPassword('dummy-password-for-timing');

export function toUserDto(u: typeof users.$inferSelect): UserDto {
  return {
    id: u.id,
    email: u.email,
    displayName: u.displayName,
    locale: u.locale,
    isAdmin: u.isAdmin,
  };
}

export function registerAuthRoutes(app: FastifyInstance, ctx: AppContext): void {
  const setSessionCookie = (reply: FastifyReply, token: string) =>
    reply.setCookie(SESSION_COOKIE, token, {
      path: '/',
      httpOnly: true,
      sameSite: 'lax',
      secure: ctx.config.COOKIE_SECURE,
      maxAge: ctx.config.SESSION_TTL_DAYS * 24 * 3600,
    });

  app.post('/auth/register', async (req, reply) => {
    if (!ctx.config.ALLOW_REGISTRATION) throw forbidden('Cadastro desativado nesta instalação');
    const input = parse(RegisterSchema, req.body);
    const existing = await ctx.db.query.users.findFirst({ where: eq(users.email, input.email) });
    if (existing) throw conflict('E-mail já cadastrado');

    const [res] = await ctx.db.insert(users).values({
      email: input.email,
      displayName: input.displayName,
      passwordHash: await hashPassword(input.password),
      locale: input.locale ?? 'pt-BR',
    });
    const user = (await ctx.db.query.users.findFirst({ where: eq(users.id, res.insertId) }))!;
    setSessionCookie(reply, await ctx.sessions.create(user.id));
    reply.code(201);
    return { user: toUserDto(user) };
  });

  app.post('/auth/login', async (req, reply) => {
    const input = parse(LoginSchema, req.body);
    await throttleLogin(ctx, req.ip, input.email);

    const user = await ctx.db.query.users.findFirst({ where: eq(users.email, input.email) });
    const ok = await verifyPassword(user?.passwordHash ?? DUMMY_HASH, input.password);
    if (!user || !ok) throw unauthorized('E-mail ou senha incorretos');
    await ctx.redis.del(loginKey(req.ip, input.email));

    setSessionCookie(reply, await ctx.sessions.create(user.id));
    return { user: toUserDto(user) };
  });

  app.post('/auth/logout', async (req, reply) => {
    await ctx.sessions.destroy(req.cookies[SESSION_COOKIE]);
    reply.clearCookie(SESSION_COOKIE, { path: '/' });
    return { ok: true };
  });

  app.get('/auth/me', async (req) => {
    const userId = requireUser(req);
    const user = await ctx.db.query.users.findFirst({ where: eq(users.id, userId) });
    if (!user) throw unauthorized();
    return { user: toUserDto(user) };
  });
}

/** No máximo 10 tentativas de login por IP+e-mail a cada 15 minutos. */
const loginKey = (ip: string, email: string) => `login-attempts:${ip}:${email}`;

async function throttleLogin(ctx: AppContext, ip: string, email: string): Promise<void> {
  const k = loginKey(ip, email);
  const attempts = await ctx.redis.incr(k);
  if (attempts === 1) await ctx.redis.expire(k, 15 * 60);
  if (attempts > 10) {
    throw new AppError(429, 'too_many_requests', 'Muitas tentativas. Tente de novo mais tarde.');
  }
}
