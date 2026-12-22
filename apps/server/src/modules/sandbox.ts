/**
 * Código de terceiros isolado em QuickJS/WASM (RN-116). O código do módulo
 * (ou de uma macro) roda numa máquina JavaScript separada, sem `require`,
 * `process`, rede ou disco: só enxerga o objeto `vtt`, cujas funções passam
 * por `host.call()` no servidor, que decide o que é permitido.
 *
 * Limites: memória e pilha por instância; tempo de CPU por entrada no código
 * (interrompe laços infinitos); prazo para cada chamada ao servidor; número
 * de chamadas pendentes. Os dados atravessam a fronteira só como JSON.
 */
import variant from '@jitl/quickjs-wasmfile-release-sync';
import {
  newQuickJSWASMModuleFromVariant,
  shouldInterruptAfterDeadline,
  type QuickJSContext,
  type QuickJSHandle,
  type QuickJSRuntime,
  type QuickJSSyncVariant,
  type QuickJSWASMModule,
} from 'quickjs-emscripten-core';
import { API_VERSION } from '@vttrpg/shared';

/**
 * Uma instância WASM por máquina (~3 ms): se o código isolado for
 * interrompido no meio, a instância pode ficar inconsistente, e assim isso
 * nunca afeta outra máquina. Uma instância "contaminada" é só abandonada.
 */
function quickjs(): Promise<QuickJSWASMModule> {
  // Os tipos do pacote são vistos como CommonJS; em ESM o default já é a variante.
  return newQuickJSWASMModuleFromVariant(variant as unknown as QuickJSSyncVariant);
}

export interface SandboxHost {
  /** Chamada vinda do código isolado (`api`, `store.get`, `net.fetch`…). */
  call(name: string, args: unknown[]): Promise<unknown>;
  log(level: 'info' | 'warn' | 'error', message: string): void;
}

export interface SandboxLimits {
  memoryBytes: number;
  /** Tempo de CPU por entrada no código isolado. */
  cpuMs: number;
  /** Prazo de cada chamada ao servidor. */
  callTimeoutMs: number;
  /** Prazo total de um evento ou execução (esperas incluídas). */
  totalTimeoutMs: number;
  maxPending: number;
}

export const DEFAULT_LIMITS: SandboxLimits = {
  memoryBytes: 32 * 1024 * 1024,
  cpuMs: 100,
  callTimeoutMs: 5_000,
  totalTimeoutMs: 10_000,
  maxPending: 20,
};

/** Erro de código isolado: a mensagem é do código de terceiros, nunca do servidor. */
export class SandboxError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SandboxError';
  }
}

// Monta `vtt` e `console` dentro da máquina isolada. `__host` e `__log` são
// removidos do escopo global para o código do módulo só falar pelo `vtt`.
const PRELUDE = String.raw`
(() => {
  const host = globalThis.__host;
  const hostLog = globalThis.__log;
  delete globalThis.__host;
  delete globalThis.__log;
  const call = (name, ...args) =>
    host(name, JSON.stringify(args)).then((r) => (r === undefined ? undefined : JSON.parse(r)));
  const text = (a) => a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ');
  const logger = (level) => (...a) => hostLog(level, text(a));
  const listeners = new Map();
  const meta = JSON.parse(globalThis.__meta);
  delete globalThis.__meta;
  const vtt = Object.freeze({
    apiVersion: meta.apiVersion,
    moduleId: meta.moduleId,
    settings: Object.freeze(meta.settings),
    context: meta.context === undefined ? undefined : Object.freeze(meta.context),
    on(name, fn) {
      if (typeof name !== 'string' || typeof fn !== 'function') {
        throw new TypeError('vtt.on(evento, função)');
      }
      if (!listeners.has(name)) listeners.set(name, []);
      listeners.get(name).push(fn);
    },
    api: (name, data) => call('api', name, data === undefined ? {} : data),
    store: Object.freeze({
      get: (key) => call('store.get', key),
      set: (key, value) => call('store.set', key, value === undefined ? null : value),
    }),
    net: Object.freeze({ fetch: (url, options) => call('net.fetch', url, options || {}) }),
  });
  globalThis.vtt = vtt;
  globalThis.console = Object.freeze({
    log: logger('info'),
    info: logger('info'),
    warn: logger('warn'),
    error: logger('error'),
  });
  globalThis.__dispatch = async (name, json) => {
    const data = JSON.parse(json);
    for (const fn of listeners.get(name) || []) await fn(data);
  };
  globalThis.__listening = () => JSON.stringify([...listeners.keys()]);
})();
`;

export interface SandboxMeta {
  moduleId: string | null;
  settings: Record<string, unknown>;
  /** Contexto de uma macro (token, ator, combatente ativo). */
  context?: unknown;
}

export class Sandbox {
  private pending = 0;
  private disposed = false;
  /** Interrompida por tempo ou memória: não é seguro reutilizar nem liberar. */
  private tainted = false;

  private constructor(
    private readonly rt: QuickJSRuntime,
    private readonly vm: QuickJSContext,
    private readonly limits: SandboxLimits,
  ) {}

  /** Cria a máquina, define o `vtt` e roda o código (que registra os ouvintes). */
  static async create(
    code: string,
    filename: string,
    host: SandboxHost,
    meta: SandboxMeta,
    limits: SandboxLimits = DEFAULT_LIMITS,
  ): Promise<Sandbox> {
    const Q = await quickjs();
    const rt = Q.newRuntime();
    rt.setMemoryLimit(limits.memoryBytes);
    // Pilha do QuickJS menor que a do Node: a recursão sem fim vira erro dentro
    // da máquina, e não um estouro da pilha do próprio servidor.
    rt.setMaxStackSize(256 * 1024);
    rt.setMaxStackSize(512 * 1024);
    const vm = rt.newContext();
    const box = new Sandbox(rt, vm, limits);
    try {
      box.installHost(host);
      const metaHandle = vm.newString(
        JSON.stringify({ apiVersion: API_VERSION, ...meta, context: meta.context }),
      );
      vm.setProp(vm.global, '__meta', metaHandle);
      metaHandle.dispose();
      box.run(() => vm.evalCode(PRELUDE, 'prelude.js'));
      const result = box.run(() => vm.evalCode(code, filename, { type: 'global' }));
      // Código que devolve uma promessa (top-level async) precisa terminar.
      await box.settle(result);
      return box;
    } catch (err) {
      box.dispose();
      throw err;
    }
  }

  /** Eventos que o código registrou com `vtt.on`. */
  listening(): string[] {
    const fn = this.vm.getProp(this.vm.global, '__listening');
    try {
      const out = this.run(() => this.vm.callFunction(fn, this.vm.undefined));
      try {
        return JSON.parse(this.vm.getString(out)) as string[];
      } finally {
        out.dispose();
      }
    } finally {
      fn.dispose();
    }
  }

  /** Entrega um evento aos ouvintes registrados e espera todos terminarem. */
  async emit(name: string, data: unknown): Promise<void> {
    await this.invoke('__dispatch', [name, JSON.stringify(data)]);
  }

  /** Chama uma função global definida pelo código (ex.: `__main` das macros). */
  async invoke(fnName: string, args: string[]): Promise<void> {
    if (this.disposed) throw new SandboxError('Máquina descartada');
    const fn = this.vm.getProp(this.vm.global, fnName);
    const handles = args.map((a) => this.vm.newString(a));
    try {
      const result = this.run(() => this.vm.callFunction(fn, this.vm.undefined, ...handles));
      await this.settle(result);
    } finally {
      fn.dispose();
      for (const h of handles) h.dispose();
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    // Uma máquina interrompida pode ter objetos vivos e abortar ao liberar:
    // a instância WASM é dela só, então basta abandoná-la ao coletor de lixo.
    if (this.tainted) return;
    try {
      this.vm.dispose();
      this.rt.dispose();
    } catch {
      /* idem */
    }
  }

  get isDisposed(): boolean {
    return this.disposed;
  }

  /** Foi interrompida (CPU, memória ou prazo): deve ser descartada. */
  get isTainted(): boolean {
    return this.tainted;
  }

  // ---------- internos ----------

  private installHost(host: SandboxHost): void {
    const { vm } = this;
    const log = vm.newFunction('__log', (levelH, msgH) => {
      const level = vm.getString(levelH);
      const message = vm.getString(msgH).slice(0, 2000);
      host.log(level === 'warn' || level === 'error' ? level : 'info', message);
    });
    vm.setProp(vm.global, '__log', log);
    log.dispose();

    const call = vm.newFunction('__host', (nameH, argsH) => {
      const name = vm.getString(nameH);
      const raw = vm.getString(argsH);
      const deferred = vm.newPromise();
      if (this.pending >= this.limits.maxPending) {
        const err = vm.newError('Chamadas demais ao mesmo tempo');
        deferred.reject(err);
        err.dispose();
        return deferred.handle;
      }
      this.pending++;
      let timer: NodeJS.Timeout | undefined;
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new SandboxError(`'${name}' demorou demais`)),
          this.limits.callTimeoutMs,
        );
      });
      Promise.race([
        Promise.resolve().then(() => host.call(name, JSON.parse(raw) as unknown[])),
        timeout,
      ])
        .then(
          (value) => {
            if (this.disposed) return;
            const json = value === undefined ? undefined : JSON.stringify(value);
            if (json === undefined) deferred.resolve(vm.undefined);
            else {
              const h = vm.newString(json);
              deferred.resolve(h);
              h.dispose();
            }
          },
          (err: unknown) => {
            if (this.disposed) return;
            const h = vm.newError(err instanceof Error ? err.message : String(err));
            deferred.reject(h);
            h.dispose();
          },
        )
        .finally(() => {
          clearTimeout(timer);
          this.pending--;
          if (!this.disposed) {
            // Retoma o código que esperava esta chamada.
            this.drain();
          }
        });
      return deferred.handle;
    });
    vm.setProp(vm.global, '__host', call);
    call.dispose();
  }

  /** Converte o erro do código isolado; interrupções contaminam a máquina. */
  private fail(err: { name?: string; message?: string } | string): SandboxError {
    const msg = typeof err === 'string' ? err : (err.message ?? '');
    const name = typeof err === 'string' ? '' : (err.name ?? '');
    // Erros internos (tempo, memória, pilha) podem deixar a máquina inconsistente.
    if (FATAL.has(msg) || name === 'InternalError' || /stack/i.test(msg)) this.tainted = true;
    return new SandboxError(describe(err));
  }

  /** Entra no código isolado com o relógio de CPU zerado. */
  private run(fn: () => ReturnType<QuickJSContext['evalCode']>): QuickJSHandle {
    this.rt.setInterruptHandler(shouldInterruptAfterDeadline(Date.now() + this.limits.cpuMs));
    let result: ReturnType<QuickJSContext['evalCode']>;
    try {
      result = fn();
    } catch (err) {
      // Falha no próprio WASM (ex.: pilha do Node): a máquina não é mais confiável.
      this.tainted = true;
      throw new SandboxError(describe({ message: (err as Error).message }));
    }
    if (result.error) {
      const err = this.vm.dump(result.error) as { name?: string; message?: string } | string;
      result.error.dispose();
      throw this.fail(err);
    }
    return result.value;
  }

  private drain(): void {
    this.rt.setInterruptHandler(shouldInterruptAfterDeadline(Date.now() + this.limits.cpuMs));
    let res: ReturnType<QuickJSRuntime['executePendingJobs']>;
    try {
      res = this.rt.executePendingJobs();
    } catch {
      this.tainted = true;
      return;
    }
    if (res.error) {
      // O erro aparece também na promessa de quem esperava; aqui só soltamos o handle.
      const err = this.vm.dump(res.error) as { message?: string } | string;
      res.error.dispose();
      this.fail(err);
    }
  }

  /** Espera a promessa devolvida pelo código (ou aceita um valor comum). */
  private async settle(handle: QuickJSHandle): Promise<void> {
    try {
      if (this.vm.typeof(handle) !== 'object') return;
      const state = this.vm.getPromiseState(handle);
      if (state.type === 'fulfilled' && state.notAPromise) return;
      const native = this.vm.resolvePromise(handle);
      this.drain();
      let timer: NodeJS.Timeout | undefined;
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new SandboxError('Tempo total esgotado')),
          this.limits.totalTimeoutMs,
        );
      });
      try {
        const result = await Promise.race([native, timeout]);
        if (result.error) {
          const err = this.vm.dump(result.error) as { name?: string; message?: string } | string;
          result.error.dispose();
          throw this.fail(err);
        }
        result.value.dispose();
      } catch (err) {
        // Prazo total esgotado: a máquina ficou esperando algo e não deve continuar.
        if (err instanceof SandboxError && err.message === 'Tempo total esgotado')
          this.tainted = true;
        throw err;
      } finally {
        clearTimeout(timer);
      }
    } finally {
      if (handle.alive) handle.dispose();
    }
  }
}

const FATAL = new Set(['interrupted', 'out of memory', 'stack overflow']);

function describe(err: { name?: string; message?: string } | string): string {
  if (typeof err === 'string') return err.slice(0, 500);
  const msg = err.message ?? 'erro';
  if (msg === 'interrupted') return 'Tempo de CPU esgotado (laço infinito?)';
  if (msg === 'out of memory') return 'Memória esgotada';
  if (/stack/i.test(msg)) return 'Recursão profunda demais';
  return `${err.name && err.name !== 'Error' ? `${err.name}: ` : ''}${msg}`.slice(0, 500);
}
