/**
 * Tokens pessoais da API pública. O segredo aparece uma vez; o banco guarda
 * só o hash (sha256). Formato: `vtt_<prefixo>_<segredo>`: o prefixo localiza
 * a linha, o hash confere em tempo constante.
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { and, desc, eq, isNull } from 'drizzle-orm';
import type { ApiScope, ApiTokenDto, CreatedApiTokenDto } from '@vttrpg/shared';
import type { AppContext } from '../context.js';
import { apiTokens } from '../db/schema.js';
import { badRequest, notFound } from '../http/errors.js';
import { getRole } from './membership.js';

export type ApiTokenRow = typeof apiTokens.$inferSelect;

const MAX_TOKENS = 20;

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

export function toApiTokenDto(row: ApiTokenRow): ApiTokenDto {
  return {
    id: row.id,
    name: row.name,
    prefix: row.prefix,
    scopes: row.scopes,
    campaignId: row.campaignId,
    createdAt: row.createdAt.toISOString(),
    expiresAt: row.expiresAt?.toISOString() ?? null,
    lastUsedAt: row.lastUsedAt?.toISOString() ?? null,
    revokedAt: row.revokedAt?.toISOString() ?? null,
  };
}

export async function listTokens(ctx: AppContext, userId: number): Promise<ApiTokenDto[]> {
  const rows = await ctx.db
    .select()
    .from(apiTokens)
    .where(eq(apiTokens.userId, userId))
    .orderBy(desc(apiTokens.id));
  return rows.map(toApiTokenDto);
}

export async function createToken(
  ctx: AppContext,
  userId: number,
  input: {
    name: string;
    scopes: ApiScope[];
    campaignId: number | null;
    expiresInDays: number | null;
  },
): Promise<CreatedApiTokenDto> {
  const active = await ctx.db
    .select({ id: apiTokens.id })
    .from(apiTokens)
    .where(and(eq(apiTokens.userId, userId), isNull(apiTokens.revokedAt)));
  if (active.length >= MAX_TOKENS) throw badRequest(`Limite de ${MAX_TOKENS} tokens ativos`);
  if (input.campaignId !== null && !(await getRole(ctx.db, input.campaignId, userId))) {
    throw badRequest('Você não participa dessa campanha');
  }
  const prefix = randomBytes(6).toString('hex');
  const secret = `vtt_${prefix}_${randomBytes(32).toString('base64url')}`;
  const [res] = await ctx.db.insert(apiTokens).values({
    userId,
    name: input.name,
    prefix,
    tokenHash: sha256(secret),
    scopes: [...new Set(input.scopes)],
    campaignId: input.campaignId,
    expiresAt: input.expiresInDays ? new Date(Date.now() + input.expiresInDays * 86_400_000) : null,
  });
  const row = (await ctx.db.query.apiTokens.findFirst({ where: eq(apiTokens.id, res.insertId) }))!;
  return { token: toApiTokenDto(row), secret };
}

export async function revokeToken(ctx: AppContext, userId: number, id: number): Promise<void> {
  const [res] = await ctx.db
    .update(apiTokens)
    .set({ revokedAt: new Date() })
    .where(and(eq(apiTokens.id, id), eq(apiTokens.userId, userId), isNull(apiTokens.revokedAt)));
  if (res.affectedRows === 0) throw notFound('Token não encontrado');
}

/** Token válido (não revogado nem vencido) para o segredo, ou null. */
export async function resolveToken(ctx: AppContext, secret: string): Promise<ApiTokenRow | null> {
  const m = /^vtt_([0-9a-f]{12})_[A-Za-z0-9_-]{43}$/.exec(secret);
  if (!m) return null;
  const row = await ctx.db.query.apiTokens.findFirst({ where: eq(apiTokens.prefix, m[1]!) });
  if (!row || row.revokedAt) return null;
  if (row.expiresAt && row.expiresAt.getTime() <= Date.now()) return null;
  const a = Buffer.from(row.tokenHash, 'hex');
  const b = Buffer.from(sha256(secret), 'hex');
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  // Último uso com resolução de um minuto, para não gravar a cada chamada.
  if (!row.lastUsedAt || Date.now() - row.lastUsedAt.getTime() > 60_000) {
    await ctx.db.update(apiTokens).set({ lastUsedAt: new Date() }).where(eq(apiTokens.id, row.id));
  }
  return row;
}
