/**
 * Módulos de servidor em execução (RN-116). Uma máquina isolada por
 * (campanha, módulo) neste processo, criada no primeiro evento que o módulo
 * escuta e descartada quando fica ociosa, quando muda a configuração ou
 * quando é interrompida. Os eventos de cada máquina são entregues em fila.
 *
 * O módulo age em nome do mestre que o ativou, mas só pelas operações da API
 * pública cobertas pelas capacidades aprovadas: as regras de cada operação
 * são as mesmas da interface (`dispatch`).
 */
import { messageAccess, PUBLIC_API, isPublicApiName, type Capability } from '@vttrpg/shared';
import { eq } from 'drizzle-orm';
import { campaigns } from '../db/schema.js';
import { AppError } from '../http/errors.js';
import { getRole } from '../services/membership.js';
import {
  activeModules,
  pauseModule,
  storeGet,
  storeSet,
  type ActiveModule,
} from '../services/modules.js';
import { dispatch, type Kit, type Session } from '../realtime/kit.js';
import { rooms } from '../realtime/types.js';
import { MAX_EVENT_DEPTH, eventOrigin, type BusEvent } from './events.js';
import { moduleFetch } from './net.js';
import { Sandbox, SandboxError, type SandboxHost } from './sandbox.js';

const IDLE_MS = 10 * 60_000;
const MAX_FAILURES = 5;
const ACTIVE_CACHE_MS = 3_000;
const LOG_LINES = 200;

interface Instance {
  sandbox: Sandbox;
  /** Muda quando versão, capacidades, configurações ou quem ativou mudam. */
  signature: string;
  listening: Set<string>;
  lastUsed: number;
  queue: Promise<void>;
}

export function moduleLogKey(env: string, campaignId: number, moduleId: string): string {
  return `vtt-modlog:${env}:${campaignId}:${moduleId}`;
}

export async function appendModuleLog(
  kit: Kit,
  campaignId: number,
  moduleId: string,
  level: 'info' | 'warn' | 'error',
  message: string,
): Promise<void> {
  const key = moduleLogKey(kit.ctx.config.NODE_ENV, campaignId, moduleId);
  const line = JSON.stringify({
    at: new Date().toISOString(),
    level,
    message: message.slice(0, 2000),
  });
  try {
    await kit.ctx.redis
      .multi()
      .lpush(key, line)
      .ltrim(key, 0, LOG_LINES - 1)
      .expire(key, 7 * 86400)
      .exec();
  } catch {
    /* log é melhor esforço */
  }
}

function signatureOf(a: ActiveModule): string {
  return JSON.stringify([
    a.mod.manifest.version,
    [...a.granted].sort(),
    a.row.settings,
    a.row.enabledBy,
  ]);
}

export class ModuleRuntime {
  private readonly instances = new Map<string, Instance>();
  private readonly failures = new Map<string, number>();
  private readonly creating = new Map<string, Promise<Instance | null>>();
  private readonly activeCache = new Map<number, { at: number; list: Promise<ActiveModule[]> }>();
  private readonly sweeper: NodeJS.Timeout;
  private readonly off: () => void;

  constructor(private readonly kit: Kit) {
    this.off = kit.events.on((e) => this.handle(e));
    this.sweeper = setInterval(() => this.sweep(), 60_000);
    this.sweeper.unref();
  }

  stop(): void {
    this.off();
    clearInterval(this.sweeper);
    for (const inst of this.instances.values()) inst.sandbox.dispose();
    this.instances.clear();
  }

  /** Algo mudou nos módulos da campanha: relê a lista e recria as máquinas afetadas. */
  /** Pacotes recarregados: todas as máquinas recomeçam com o código novo. */
  invalidateAll(): void {
    this.activeCache.clear();
    this.failures.clear();
    for (const inst of this.instances.values()) inst.sandbox.dispose();
    this.instances.clear();
  }

  invalidate(campaignId: number, moduleId?: string): void {
    this.activeCache.delete(campaignId);
    for (const key of this.failures.keys()) {
      const [c, m] = key.split(':');
      if (Number(c) === campaignId && (!moduleId || m === moduleId)) this.failures.delete(key);
    }
    for (const [key, inst] of this.instances) {
      const [c, m] = key.split(':');
      if (Number(c) === campaignId && (!moduleId || m === moduleId)) {
        inst.sandbox.dispose();
        this.instances.delete(key);
      }
    }
  }

  private async active(campaignId: number): Promise<ActiveModule[]> {
    const hit = this.activeCache.get(campaignId);
    if (hit && Date.now() - hit.at < ACTIVE_CACHE_MS) return hit.list;
    const list = (async () => {
      const campaign = await this.kit.ctx.db.query.campaigns.findFirst({
        where: eq(campaigns.id, campaignId),
      });
      if (!campaign || campaign.status === 'archived') return [];
      return (await activeModules(this.kit.ctx, campaign)).filter((a) => a.mod.serverCode);
    })();
    this.activeCache.set(campaignId, { at: Date.now(), list });
    list.catch(() => this.activeCache.delete(campaignId));
    return list;
  }

  private async handle(event: BusEvent): Promise<void> {
    if (event.depth >= MAX_EVENT_DEPTH) return;
    const list = await this.active(event.campaignId);
    for (const a of list) {
      const enabledBy = a.row.enabledBy;
      if (!enabledBy) continue;
      // O módulo vê o que o mestre que o ativou veria (sussurros alheios, não).
      if (
        event.audience.kind === 'message' &&
        messageAccess(event.audience, { userId: enabledBy, role: 'gm' }) === 'none'
      ) {
        continue;
      }
      const inst = await this.instance(event.campaignId, a);
      if (!inst || !inst.listening.has(event.name)) continue;
      inst.lastUsed = Date.now();
      let target = inst;
      inst.queue = inst.queue
        .then(async () => {
          // A máquina foi trocada enquanto o evento esperava (interrompida,
          // reconfigurada): entrega na atual, se o módulo ainda estiver ativo.
          if (target.sandbox.isDisposed) {
            const fresh = await this.instance(event.campaignId, a);
            if (!fresh) return;
            target = fresh;
          }
          await eventOrigin.run({ depth: event.depth + 1, automation: false }, () =>
            target.sandbox.emit(event.name, {
              ...event.data,
              campaignId: event.campaignId,
              at: event.at,
            }),
          );
        })
        .then(
          () => {
            this.failures.delete(`${event.campaignId}:${a.mod.id}`);
          },
          (err: unknown) => this.failed(event.campaignId, a.mod.id, target, err),
        );
    }
  }

  private async instance(campaignId: number, a: ActiveModule): Promise<Instance | null> {
    const key = `${campaignId}:${a.mod.id}`;
    const signature = signatureOf(a);
    const current = this.instances.get(key);
    if (current && current.signature === signature && !current.sandbox.isDisposed) return current;
    if (current) {
      current.sandbox.dispose();
      this.instances.delete(key);
    }
    const pending = this.creating.get(key);
    if (pending) return pending;
    const created = this.create(campaignId, a, signature).finally(() => this.creating.delete(key));
    this.creating.set(key, created);
    return created;
  }

  private async create(
    campaignId: number,
    a: ActiveModule,
    signature: string,
  ): Promise<Instance | null> {
    const host = this.hostFor(campaignId, a);
    try {
      const sandbox = await Sandbox.create(
        a.mod.serverCode!,
        `${a.mod.id}/${a.mod.manifest.server}`,
        host,
        {
          moduleId: a.mod.id,
          settings: a.row.settings,
        },
      );
      const inst: Instance = {
        sandbox,
        signature,
        listening: new Set(sandbox.listening()),
        lastUsed: Date.now(),
        queue: Promise.resolve(),
      };
      this.instances.set(`${campaignId}:${a.mod.id}`, inst);
      return inst;
    } catch (err) {
      await appendModuleLog(
        this.kit,
        campaignId,
        a.mod.id,
        'error',
        `Falha ao iniciar: ${message(err)}`,
      );
      await pauseModule(this.kit.ctx, campaignId, a.mod.id, `Falha ao iniciar: ${message(err)}`);
      this.changed(campaignId, a.mod.id);
      return null;
    }
  }

  private hostFor(campaignId: number, a: ActiveModule): SandboxHost {
    const kit = this.kit;
    const need = (cap: Capability) => {
      if (!a.granted.has(cap)) throw new Error(`O módulo não tem a capacidade '${cap}'`);
    };
    return {
      log: (level, msg) => void appendModuleLog(kit, campaignId, a.mod.id, level, msg),
      async call(name, args) {
        if (name === 'api') {
          const [api, data] = args as [string, unknown];
          if (typeof api !== 'string' || !isPublicApiName(api)) {
            throw new Error(`'${String(api)}' não faz parte da API pública`);
          }
          need(PUBLIC_API[api].capability);
          const userId = a.row.enabledBy;
          if (!userId) throw new Error('Quem ativou o módulo não está mais na campanha');
          // Quem ativou precisa continuar mestre: o módulo nunca pode mais que ele.
          if ((await getRole(kit.ctx.db, campaignId, userId)) !== 'gm') {
            throw new Error('Quem ativou o módulo não é mais mestre');
          }
          return callApi(kit, PUBLIC_API[api].op, data, { userId, campaignId });
        }
        if (name === 'store.get' || name === 'store.set') {
          need('store');
          const key = args[0];
          if (typeof key !== 'string' || !key || key.length > 100)
            throw new Error('Chave inválida');
          if (name === 'store.get') return storeGet(kit.ctx, campaignId, a.mod.id, key);
          await storeSet(kit.ctx, campaignId, a.mod.id, key, args[1]);
          kit.io.to(rooms.campaign(campaignId)).emit('module:store', { moduleId: a.mod.id, key });
          return null;
        }
        if (name === 'net.fetch') {
          need('net');
          if (!kit.ctx.config.MODULES_ALLOW_NET)
            throw new Error('Rede desligada pelo administrador');
          const hosts = a.mod.manifest.capabilities.find((c) => c.id === 'net')?.hosts ?? [];
          const [url, init] = args as [string, Record<string, unknown>];
          return moduleFetch(String(url), (init ?? {}) as never, hosts);
        }
        throw new Error(`Função desconhecida '${name}'`);
      },
    };
  }

  private async failed(campaignId: number, moduleId: string, inst: Instance, err: unknown) {
    // Contadas por (campanha, módulo): sobrevivem à troca de uma máquina interrompida.
    const key = `${campaignId}:${moduleId}`;
    const failures = (this.failures.get(key) ?? 0) + 1;
    this.failures.set(key, failures);
    await appendModuleLog(this.kit, campaignId, moduleId, 'error', message(err));
    if (inst.sandbox.isTainted) {
      inst.sandbox.dispose();
      if (this.instances.get(key) === inst) this.instances.delete(key);
    }
    if (failures >= MAX_FAILURES) {
      this.failures.delete(key);
      const reason = `${MAX_FAILURES} falhas seguidas; a última: ${message(err)}`;
      await pauseModule(this.kit.ctx, campaignId, moduleId, reason);
      this.changed(campaignId, moduleId);
    }
  }

  private changed(campaignId: number, moduleId: string): void {
    this.invalidate(campaignId, moduleId);
    this.kit.io.to(rooms.campaign(campaignId)).emit('modules:changed', { moduleId });
  }

  private sweep(): void {
    const now = Date.now();
    for (const [key, inst] of this.instances) {
      if (now - inst.lastUsed > IDLE_MS) {
        inst.sandbox.dispose();
        this.instances.delete(key);
      }
    }
  }
}

/** Chama uma operação pública e devolve só dados (erros viram mensagens para o código isolado). */
export async function callApi(
  kit: Kit,
  op: string,
  data: unknown,
  who: { userId: number; campaignId: number },
): Promise<unknown> {
  try {
    const result = await dispatch(kit, op, data, who);
    // Atravessa a fronteira como JSON (datas viram texto).
    return result === undefined ? null : (JSON.parse(JSON.stringify(result)) as unknown);
  } catch (err) {
    if (err instanceof AppError) throw new Error(err.message, { cause: err });
    throw err;
  }
}

function message(err: unknown): string {
  if (err instanceof SandboxError || err instanceof Error) return err.message;
  return String(err);
}

// ---------- Macros com script ----------

export interface ScriptRun {
  logs: string[];
}

/**
 * Roda o script de uma macro numa máquina descartável, com a sessão de quem
 * executa: `vtt.api` alcança a API pública inteira, mas cada operação confere
 * as permissões dessa pessoa (RN-103). Sem `store`, `net` nem `vtt.on`.
 */
export async function runMacroScript(
  kit: Kit,
  s: Session,
  script: string,
  context: unknown,
): Promise<ScriptRun> {
  const logs: string[] = [];
  const host: SandboxHost = {
    log: (level, msg) => {
      if (logs.length < 50) logs.push(level === 'info' ? msg : `[${level}] ${msg}`);
    },
    async call(name, args) {
      if (name !== 'api') throw new Error(`'${name}' não está disponível em macros`);
      const [api, data] = args as [string, unknown];
      if (typeof api !== 'string' || !isPublicApiName(api)) {
        throw new Error(`'${String(api)}' não faz parte da API pública`);
      }
      return callApi(kit, PUBLIC_API[api].op, data, {
        userId: s.userId,
        campaignId: s.campaign.id,
      });
    },
  };
  const code = `globalThis.__main = async function () {\n${script}\n};`;
  const box = await Sandbox.create(
    code,
    'macro.js',
    host,
    { moduleId: null, settings: {}, context },
    {
      memoryBytes: 16 * 1024 * 1024,
      cpuMs: 100,
      callTimeoutMs: 5_000,
      totalTimeoutMs: 5_000,
      maxPending: 10,
    },
  );
  try {
    await eventOrigin.run({ depth: 1, automation: false }, () => box.invoke('__main', []));
  } finally {
    box.dispose();
  }
  return { logs };
}
