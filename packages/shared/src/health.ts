import { z } from 'zod';

export const DependencyStatusSchema = z.object({
  status: z.enum(['ok', 'error']),
  latencyMs: z.number().nonnegative().optional(),
  error: z.string().optional(),
});

export const HealthResponseSchema = z.object({
  status: z.enum(['ok', 'degraded']),
  version: z.string(),
  uptimeSeconds: z.number().nonnegative(),
  checks: z.object({
    database: DependencyStatusSchema,
    redis: DependencyStatusSchema,
  }),
});

export type DependencyStatus = z.infer<typeof DependencyStatusSchema>;
export type HealthResponse = z.infer<typeof HealthResponseSchema>;
