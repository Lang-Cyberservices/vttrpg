import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

// Em dev, carrega o .env da raiz do monorepo. Variáveis já definidas no
// ambiente têm prioridade (process.loadEnvFile não sobrescreve).
const rootEnv = fileURLToPath(new URL('../../../.env', import.meta.url));
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);

/** Pasta com os sistemas instalados (um subdiretório com system.json por sistema). */
const defaultSystemsDir = fileURLToPath(new URL('../../../systems', import.meta.url));
/** Pasta com os pacotes de conteúdo (um subdiretório com pack.json por pacote). */
const defaultPacksDir = fileURLToPath(new URL('../../../packs', import.meta.url));
/** Pasta com os módulos instalados (um subdiretório com module.json por módulo). */
const defaultModulesDir = fileURLToPath(new URL('../../../modules', import.meta.url));

const bool = z.enum(['true', 'false', '1', '0']).transform((v) => v === 'true' || v === '1');

const ConfigSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    HOST: z.string().default('127.0.0.1'),
    PORT: z.coerce.number().int().min(0).default(3000),
    LOG_LEVEL: z
      .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
      .default('info'),
    WEB_ORIGIN: z.string().default('http://localhost:5180'),
    DATABASE_URL: z.string().startsWith('mysql://'),
    REDIS_URL: z.string().startsWith('redis'),

    /** Cookie de sessão só por HTTPS. Ligado por padrão em produção. */
    COOKIE_SECURE: bool.optional(),
    SESSION_TTL_DAYS: z.coerce.number().int().min(1).max(365).default(30),
    /** Permite criar conta sem convite (desligue no serviço central se quiser). */
    ALLOW_REGISTRATION: bool.default(true),

    STORAGE_DRIVER: z.enum(['s3', 'local']).default('s3'),
    LOCAL_STORAGE_DIR: z.string().default('./data/assets'),
    S3_ENDPOINT: z.string().optional(),
    S3_REGION: z.string().default('us-east-1'),
    S3_BUCKET: z.string().default('vttrpg-assets'),
    S3_ACCESS_KEY: z.string().optional(),
    S3_SECRET_KEY: z.string().optional(),
    S3_FORCE_PATH_STYLE: bool.default(true),

    SYSTEMS_DIR: z.string().default(defaultSystemsDir),
    PACKS_DIR: z.string().default(defaultPacksDir),
    MODULES_DIR: z.string().default(defaultModulesDir),
    /** O administrador permite código de módulo no servidor (QuickJS isolado). */
    MODULES_ALLOW_SERVER: bool.default(true),
    /** O administrador permite módulos chamarem a rede (só hosts aprovados, https). */
    MODULES_ALLOW_NET: bool.default(true),
    /** Tamanho máximo do zip de importação de campanha. */
    IMPORT_MAX_BYTES: z.coerce
      .number()
      .int()
      .min(1024 * 1024)
      .default(500 * 1024 * 1024),
  })
  .transform((c) => ({ ...c, COOKIE_SECURE: c.COOKIE_SECURE ?? c.NODE_ENV === 'production' }));

export type Config = z.output<typeof ConfigSchema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  // API_PORT tem prioridade: ferramentas de dev costumam injetar PORT para o front.
  const parsed = ConfigSchema.safeParse({ ...env, PORT: env.API_PORT ?? env.PORT });
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `  - ${i.path.join('.')}: ${i.message}`);
    throw new Error(`Configuração inválida:\n${issues.join('\n')}`);
  }
  return parsed.data;
}
