import type { FastifyInstance } from 'fastify';
import { ZodError, type z } from 'zod';
import type { ApiErrorBody } from '@vttrpg/shared';

/** Erro de domínio com status HTTP e código estável (usado também nos acks do socket). */
export class AppError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message: string,
    public readonly details?: unknown,
  ) {
    super(message);
    this.name = 'AppError';
  }
}

export const badRequest = (message: string, details?: unknown) =>
  new AppError(400, 'bad_request', message, details);
export const unauthorized = (message = 'Autenticação necessária') =>
  new AppError(401, 'unauthorized', message);
export const forbidden = (message = 'Sem permissão') => new AppError(403, 'forbidden', message);
export const notFound = (message = 'Não encontrado') => new AppError(404, 'not_found', message);
export const conflict = (message: string, details?: unknown) =>
  new AppError(409, 'conflict', message, details);

/** Valida com Zod e converte falhas em 400. */
export function parse<S extends z.ZodType>(schema: S, data: unknown): z.output<S> {
  const result = schema.safeParse(data);
  if (!result.success) throw badRequest('Dados inválidos', result.error.issues);
  return result.data;
}

export function registerErrorHandler(app: FastifyInstance): void {
  app.setErrorHandler((err, req, reply) => {
    if (err instanceof AppError) {
      const body: ApiErrorBody = { error: err.code, message: err.message };
      if (err.details !== undefined) body.details = err.details;
      return reply.code(err.statusCode).send(body);
    }
    if (err instanceof ZodError) {
      return reply
        .code(400)
        .send({ error: 'bad_request', message: 'Dados inválidos', details: err.issues });
    }
    const statusCode =
      typeof (err as { statusCode?: unknown }).statusCode === 'number'
        ? (err as { statusCode: number }).statusCode
        : 500;
    if (statusCode >= 500) req.log.error(err);
    const message = statusCode >= 500 ? 'Erro interno' : (err as Error).message;
    return reply.code(statusCode).send({
      error: statusCode >= 500 ? 'internal' : 'request_error',
      message,
    } satisfies ApiErrorBody);
  });
}
