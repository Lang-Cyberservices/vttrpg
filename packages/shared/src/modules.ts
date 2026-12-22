/**
 * Módulos e API pública (RN-110..116).
 *
 * Um módulo é uma pasta `modules/<id>/` com `module.json`: declara tipos,
 * dependências, compatibilidade com a API, capacidades (com o motivo de cada
 * uma), configurações, código de servidor (roda isolado em QuickJS), painéis
 * de interface (iframe isolado) e pacotes de conteúdo. O mestre ativa por
 * campanha e aprova as capacidades.
 *
 * A API pública é uma lista fechada de nomes estáveis mapeados para operações
 * internas: módulos, macros com script e tokens de API passam pelas mesmas
 * regras de posse e visibilidade da interface.
 */
import { z } from 'zod';
import { LocalizedSchema } from './i18n.js';
import { satisfies } from './semver.js';
import { RangeSchema, SemverSchema, SystemIdSchema } from './systems.js';

/** Versão da API pública (RN-115). Mudança incompatível = nova major; ver docs/api/CHANGELOG.md. */
export const API_VERSION = '1.0.0';

export function isApiCompatible(range: string, api = API_VERSION): boolean {
  return satisfies(api, range);
}

// ---------- Capacidades e API pública ----------

export const CAPABILITIES = [
  'actors:read',
  'actors:write',
  'tokens:read',
  'tokens:write',
  'chat:write',
  'dice',
  'combat:read',
  'actions',
  'effects:write',
  'store',
  'net',
] as const;
export type Capability = (typeof CAPABILITIES)[number];

/** Escopos dos tokens de API: leitura, escrita na mesa e chat/dados. */
export const API_SCOPES = ['read', 'write', 'chat'] as const;
export type ApiScope = (typeof API_SCOPES)[number];

export interface PublicApiEntry {
  /** Operação interna (evento de socket) que executa o pedido. */
  op: string;
  capability: Capability;
  scope: ApiScope;
}

/**
 * Catálogo da API pública v1. Os dados de cada chamada seguem o schema da
 * operação interna (documentado em docs/api/v1.md); mudar um contrato de
 * forma incompatível exige nova major de API_VERSION.
 */
export const PUBLIC_API = {
  'actors.list': { op: 'actor:list', capability: 'actors:read', scope: 'read' },
  'actors.get': { op: 'actor:get', capability: 'actors:read', scope: 'read' },
  'actors.create': { op: 'actor:create', capability: 'actors:write', scope: 'write' },
  'actors.update': { op: 'actor:update', capability: 'actors:write', scope: 'write' },
  'sheet.update': { op: 'sheet:update', capability: 'actors:write', scope: 'write' },
  'tokens.get': { op: 'token:fetch', capability: 'tokens:read', scope: 'read' },
  'tokens.update': { op: 'token:update', capability: 'tokens:write', scope: 'write' },
  'chat.send': { op: 'chat:send', capability: 'chat:write', scope: 'chat' },
  'dice.roll': { op: 'roll', capability: 'dice', scope: 'chat' },
  'combat.get': { op: 'combat:get', capability: 'combat:read', scope: 'read' },
  'actions.run': { op: 'action:run', capability: 'actions', scope: 'write' },
  'items.use': { op: 'item:use', capability: 'actions', scope: 'write' },
  'damage.apply': { op: 'damage:apply', capability: 'actions', scope: 'write' },
  'effects.add': { op: 'effect:add', capability: 'effects:write', scope: 'write' },
} as const satisfies Record<string, PublicApiEntry>;
export type PublicApiName = keyof typeof PUBLIC_API;
export const PUBLIC_API_NAMES = Object.keys(PUBLIC_API) as PublicApiName[];

export function isPublicApiName(name: string): name is PublicApiName {
  return Object.hasOwn(PUBLIC_API, name);
}

// ---------- Eventos (RN-112) ----------

export const MODULE_EVENTS = [
  'actor.created',
  'actor.updated',
  'actor.deleted',
  'token.created',
  'token.moved',
  'token.deleted',
  'roll.made',
  'chat.message',
  'combat.started',
  'combat.turn',
  'combat.ended',
  'item.used',
  'effect.added',
  'effect.removed',
] as const;
export type ModuleEventName = (typeof MODULE_EVENTS)[number];

export interface ModuleEventPayloads {
  'actor.created': { actorId: number; name: string; type: string };
  'actor.updated': { actorId: number; tokenId: number | null; paths: string[] };
  'actor.deleted': { actorId: number };
  'token.created': { tokenId: number; sceneId: number; actorId: number | null; name: string };
  'token.moved': {
    tokenId: number;
    sceneId: number;
    x: number;
    y: number;
    fromX: number;
    fromY: number;
  };
  'token.deleted': { tokenId: number; sceneId: number };
  'roll.made': {
    messageId: number;
    authorId: number;
    authorName: string;
    label: string | null;
    expression: string;
    total: number;
    /** Cada dado, na ordem; `kept` é false nos descartados (kh/kl, rerrolagem). */
    dice: { faces: number; value: number; kept: boolean }[];
    visibility: string;
  };
  'chat.message': {
    messageId: number;
    authorId: number;
    authorName: string;
    text: string;
    visibility: string;
  };
  'combat.started': { combatId: number; sceneId: number };
  'combat.turn': {
    combatId: number;
    sceneId: number;
    round: number;
    combatantId: number | null;
    tokenId: number | null;
    actorId: number | null;
    name: string | null;
    /** Combatente oculto, na camada do mestre ou em cena inativa: não anuncie aos jogadores. */
    hidden: boolean;
  };
  'combat.ended': { combatId: number; sceneId: number };
  'item.used': {
    itemId: number;
    actorId: number;
    tokenId: number | null;
    actionId: string;
    name: string;
  };
  'effect.added': {
    effectId: number;
    actorId: number | null;
    tokenId: number | null;
    label: string;
    conditionId: string | null;
  };
  'effect.removed': { effectId: number };
}

export interface ModuleEvent<N extends ModuleEventName = ModuleEventName> {
  name: N;
  campaignId: number;
  data: ModuleEventPayloads[N];
  at: string;
}

// ---------- Manifesto ----------

export const MODULE_KINDS = ['interface', 'integration', 'content', 'gm-tool', 'system'] as const;
export type ModuleKind = (typeof MODULE_KINDS)[number];

const HostSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^(\*\.)?([a-z0-9-]+\.)+[a-z]{2,}$/, 'Host inválido (ex.: discord.com ou *.exemplo.com)');

export const CapabilityRequestSchema = z.object({
  id: z.enum(CAPABILITIES),
  reason: LocalizedSchema,
  /** Só em `net`: hosts que o módulo pode chamar (https). */
  hosts: z.array(HostSchema).min(1).max(20).optional(),
});
export type CapabilityRequest = z.infer<typeof CapabilityRequestSchema>;

export const ModuleSettingDefSchema = z.object({
  key: z.string().regex(/^[a-zA-Z][a-zA-Z0-9_]{0,40}$/),
  type: z.enum(['text', 'number', 'boolean', 'url']),
  label: LocalizedSchema,
  hint: LocalizedSchema.optional(),
  default: z.union([z.string().max(2000), z.number(), z.boolean()]).optional(),
});
export type ModuleSettingDef = z.infer<typeof ModuleSettingDefSchema>;

const ModuleFileSchema = z
  .string()
  .regex(/^([a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_.-]+$/, 'Caminho inválido')
  .refine((p) => !p.split('/').some((s) => s === '..' || s === '.'), 'Caminho inválido');

export const ModulePanelSchema = z.object({
  id: z.string().regex(/^[a-z][a-z0-9-]{0,40}$/),
  label: LocalizedSchema,
  icon: z.string().min(1).max(8),
  entry: ModuleFileSchema.refine((p) => p.endsWith('.html'), 'O painel precisa ser um .html'),
  gmOnly: z.boolean().default(false),
});
export type ModulePanel = z.infer<typeof ModulePanelSchema>;

export const ModuleManifestSchema = z
  .object({
    id: SystemIdSchema,
    name: LocalizedSchema,
    description: LocalizedSchema.optional(),
    version: SemverSchema,
    /** Faixa da API pública que o módulo usa (RN-115). */
    apiVersion: RangeSchema,
    minPlatformVersion: SemverSchema,
    license: z.string().max(100),
    authors: z.array(z.string().trim().min(1).max(200)).min(1).max(20),
    url: z.url().optional(),
    kinds: z.array(z.enum(MODULE_KINDS)).min(1),
    dependencies: z
      .array(z.object({ id: SystemIdSchema, version: RangeSchema }))
      .max(20)
      .default([]),
    /** Sistemas compatíveis; ausente = qualquer sistema. */
    systems: z
      .array(z.object({ id: SystemIdSchema, version: RangeSchema }))
      .max(20)
      .optional(),
    capabilities: z.array(CapabilityRequestSchema).max(CAPABILITIES.length).default([]),
    settings: z.array(ModuleSettingDefSchema).max(30).default([]),
    /** Código de servidor (roda isolado em QuickJS). */
    server: ModuleFileSchema.refine(
      (p) => p.endsWith('.js'),
      'O código precisa ser .js',
    ).optional(),
    panels: z.array(ModulePanelSchema).max(5).default([]),
    /** Pastas com pack.json dentro do módulo (módulos de conteúdo). */
    packs: z.array(ModuleFileSchema).max(10).default([]),
  })
  .superRefine((m, ctx) => {
    const caps = new Set<string>();
    m.capabilities.forEach((c, i) => {
      if (caps.has(c.id)) {
        ctx.addIssue({ code: 'custom', path: ['capabilities', i], message: 'Capacidade repetida' });
      }
      caps.add(c.id);
      if (c.id === 'net' && !c.hosts) {
        ctx.addIssue({
          code: 'custom',
          path: ['capabilities', i, 'hosts'],
          message: "A capacidade 'net' precisa listar os hosts",
        });
      }
      if (c.id !== 'net' && c.hosts) {
        ctx.addIssue({
          code: 'custom',
          path: ['capabilities', i, 'hosts'],
          message: "Só a capacidade 'net' tem hosts",
        });
      }
    });
    const ids = new Set<string>();
    m.panels.forEach((p, i) => {
      if (ids.has(p.id)) {
        ctx.addIssue({ code: 'custom', path: ['panels', i], message: 'Painel repetido' });
      }
      ids.add(p.id);
    });
    const keys = new Set<string>();
    m.settings.forEach((s, i) => {
      if (keys.has(s.key)) {
        ctx.addIssue({ code: 'custom', path: ['settings', i], message: 'Configuração repetida' });
      }
      keys.add(s.key);
    });
    if (m.dependencies.some((d) => d.id === m.id)) {
      ctx.addIssue({ code: 'custom', path: ['dependencies'], message: 'Depende de si mesmo' });
    }
  });
export type ModuleManifest = z.output<typeof ModuleManifestSchema>;

/** Hosts aprovados batem com o pedido? (`*.x.com` cobre subdomínios, não o próprio x.com). */
export function hostAllowed(host: string, patterns: readonly string[]): boolean {
  const h = host.toLowerCase();
  return patterns.some((p) => (p.startsWith('*.') ? h.endsWith(p.slice(1)) : h === p));
}

export type ModuleSettingValue = string | number | boolean;
export type ModuleSettings = Record<string, ModuleSettingValue>;

/** Confere e completa as configurações com os padrões do manifesto. */
export function normalizeModuleSettings(
  defs: readonly ModuleSettingDef[],
  input: Record<string, unknown>,
): ModuleSettings {
  const out: ModuleSettings = {};
  for (const d of defs) {
    const v = input[d.key] ?? d.default;
    if (v === undefined || v === '') continue;
    if (d.type === 'number') {
      const n = typeof v === 'number' ? v : Number(v);
      if (!Number.isFinite(n)) throw new Error(`'${d.key}' precisa ser um número`);
      out[d.key] = n;
    } else if (d.type === 'boolean') {
      out[d.key] = v === true || v === 'true';
    } else {
      const s = String(v).slice(0, 2000);
      if (d.type === 'url' && !/^https:\/\/[^\s]+$/.test(s)) {
        throw new Error(`'${d.key}' precisa ser um endereço https`);
      }
      out[d.key] = s;
    }
  }
  return out;
}

// ---------- DTOs e protocolo ----------

export type ModuleStatus = 'ok' | 'invalid' | 'incompatible' | 'missing-dependency' | 'disabled';

export interface ModuleInfoDto {
  id: string;
  status: ModuleStatus;
  errors: string[];
  name: string;
  description: string | null;
  version: string | null;
  apiVersion: string | null;
  license: string | null;
  authors: string[];
  kinds: ModuleKind[];
  dependencies: { id: string; version: string }[];
  capabilities: { id: Capability; reason: string; hosts?: string[] }[];
  settings: { key: string; type: string; label: string; hint: string | null; default?: unknown }[];
  panels: { id: string; label: string; icon: string; entry: string; gmOnly: boolean }[];
  hasServer: boolean;
  packs: string[];
}

export interface CampaignModuleDto {
  moduleId: string;
  enabled: boolean;
  granted: Capability[];
  approvedVersion: string | null;
  /** Ativo mas parado: versão nova pediu capacidade nova, falhas seguidas ou módulo indisponível. */
  paused: string | null;
  settings: ModuleSettings;
}

/** Módulo ativo como a mesa o vê (painéis e capacidades para a ponte do iframe). */
export interface ActiveModuleDto {
  id: string;
  name: string;
  version: string;
  granted: Capability[];
  panels: ModuleInfoDto['panels'];
}

export const ModuleIdSchema = z.object({ moduleId: SystemIdSchema });
export const ModuleEnableSchema = z.object({
  moduleId: SystemIdSchema,
  /** Capacidades que o mestre aprova: precisam ser todas as pedidas. */
  granted: z.array(z.enum(CAPABILITIES)).max(CAPABILITIES.length),
});
export const ModuleSettingsSchema = z.object({
  moduleId: SystemIdSchema,
  settings: z.record(z.string(), z.union([z.string().max(2000), z.number(), z.boolean()])),
});
export const ModuleStoreGetSchema = z.object({
  moduleId: SystemIdSchema,
  key: z.string().min(1).max(100),
});
export const ModuleStoreSetSchema = ModuleStoreGetSchema.extend({ value: z.unknown() });

export interface ModuleLogLine {
  at: string;
  level: 'info' | 'warn' | 'error';
  message: string;
}

// ---------- Tokens de API ----------

export const CreateApiTokenSchema = z.object({
  name: z.string().trim().min(1).max(60),
  scopes: z.array(z.enum(API_SCOPES)).min(1).max(API_SCOPES.length),
  campaignId: z.number().int().positive().nullable().default(null),
  /** Dias até expirar; null = sem validade. */
  expiresInDays: z.number().int().min(1).max(365).nullable().default(90),
});

export interface ApiTokenDto {
  id: number;
  name: string;
  prefix: string;
  scopes: ApiScope[];
  campaignId: number | null;
  createdAt: string;
  expiresAt: string | null;
  lastUsedAt: string | null;
  revokedAt: string | null;
}

export interface CreatedApiTokenDto {
  token: ApiTokenDto;
  /** O segredo completo, mostrado uma vez só. */
  secret: string;
}

/** O nome da API cabe nos escopos do token? */
export function scopeAllows(scopes: readonly ApiScope[], name: PublicApiName): boolean {
  return scopes.includes(PUBLIC_API[name].scope);
}

/** Cada dado de uma rolagem, na ordem (payload de `roll.made`). */
export function diceOf(roll: {
  terms: { sides: number; dice: { value: number; kept: boolean }[] }[];
}): { faces: number; value: number; kept: boolean }[] {
  const out: { faces: number; value: number; kept: boolean }[] = [];
  for (const term of roll.terms) {
    for (const die of term.dice) out.push({ faces: term.sides, value: die.value, kept: die.kept });
  }
  return out;
}

/** `module:list`: o mestre recebe tudo; os demais, só os ativos. */
export interface ModuleListDto {
  installed: ModuleInfoDto[];
  campaign: CampaignModuleDto[];
  active: ActiveModuleDto[];
}
