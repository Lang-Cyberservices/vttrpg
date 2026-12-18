import type { ApiErrorBody } from '@vttrpg/shared';

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly details?: unknown,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

/** Chamada à API (via proxy /api do Vite em dev; mesmo domínio em produção). */
export async function api<T>(method: string, path: string, body?: unknown): Promise<T> {
  const init: RequestInit = { method, credentials: 'same-origin', headers: {} };
  if (body instanceof FormData) init.body = body;
  else if (body !== undefined) {
    (init.headers as Record<string, string>)['content-type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  const res = await fetch(`/api${path}`, init);
  const text = await res.text();
  const data = text ? JSON.parse(text) : undefined;
  if (!res.ok) {
    const err = (data ?? {}) as Partial<ApiErrorBody>;
    throw new ApiError(
      res.status,
      err.error ?? 'error',
      err.message ?? res.statusText,
      err.details,
    );
  }
  return data as T;
}

export const http = {
  get: <T>(p: string) => api<T>('GET', p),
  post: <T>(p: string, b: unknown = {}) => api<T>('POST', p, b),
  patch: <T>(p: string, b: unknown) => api<T>('PATCH', p, b),
  del: <T>(p: string) => api<T>('DELETE', p),
};

export function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
