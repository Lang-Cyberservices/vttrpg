import { describe, expect, it } from 'vitest';
import { isInternalAddress, moduleFetch, NetError } from '../src/modules/net.js';
import { Sandbox, SandboxError, type SandboxHost } from '../src/modules/sandbox.js';

function host(calls: { name: string; args: unknown[] }[] = [], logs: string[] = []): SandboxHost {
  return {
    async call(name, args) {
      calls.push({ name, args });
      if (name === 'api' && args[0] === 'falha') throw new Error('recusado');
      return { ok: true, echo: args[1] ?? null };
    },
    log: (level, msg) => logs.push(`${level}:${msg}`),
  };
}

const meta = { moduleId: 'teste', settings: { cor: 'azul' } };

/** Isolamento do código de terceiros (RN-116). */
describe('sandbox QuickJS', () => {
  it('não expõe nada do Node e congela o objeto vtt', async () => {
    const logs: string[] = [];
    const box = await Sandbox.create(
      `vtt.on('x', () => {
        console.log(typeof require, typeof process, typeof fetch, typeof __host, vtt.settings.cor);
        try { vtt.api = null; } catch (e) { console.log('congelado'); }
      });`,
      't.js',
      host([], logs),
      meta,
    );
    expect(box.listening()).toEqual(['x']);
    await box.emit('x', {});
    expect(logs[0]).toBe('info:undefined undefined undefined undefined azul');
    box.dispose();
  });

  it('chamadas ao servidor viram promessas; erros chegam ao código como exceções', async () => {
    const calls: { name: string; args: unknown[] }[] = [];
    const logs: string[] = [];
    const box = await Sandbox.create(
      `vtt.on('x', async (e) => {
        const r = await vtt.api('actors.get', { actorId: e.id });
        console.log(JSON.stringify(r));
        try { await vtt.api('falha', {}); } catch (err) { console.log('pegou', err.message); }
        await vtt.store.set('k', 1);
      });`,
      't.js',
      host(calls, logs),
      meta,
    );
    await box.emit('x', { id: 7 });
    expect(calls.map((c) => c.name)).toEqual(['api', 'api', 'store.set']);
    expect(calls[0]!.args).toEqual(['actors.get', { actorId: 7 }]);
    expect(logs).toEqual(['info:{"ok":true,"echo":{"actorId":7}}', 'info:pegou recusado']);
    box.dispose();
  });

  it('interrompe laço infinito, síncrono ou depois de um await', async () => {
    const box = await Sandbox.create(
      `vtt.on('a', () => { while (true) {} });
       vtt.on('b', async () => { await vtt.api('x'); for (;;) {} });`,
      't.js',
      host(),
      meta,
    );
    await expect(box.emit('a', {})).rejects.toThrow(SandboxError);
    expect(box.isTainted).toBe(true);
    box.dispose();
    const box2 = await Sandbox.create(
      `vtt.on('b', async () => { await vtt.api('x'); for (;;) {} });`,
      't.js',
      host(),
      meta,
    );
    await expect(box2.emit('b', {})).rejects.toThrow(/CPU/);
    box2.dispose();
  });

  // Falha conhecida: o build do quickjs-emscripten 0.32.0 não tem malloc_usable_size, então o
  // QuickJS não soma o que já alocou e só barra uma alocação que sozinha passe do limite.
  // Uma lista ligada (~25 MB em objetos pequenos, nenhuma alocação grande) passa sempre, sem
  // depender da velocidade da máquina. it.fails avisa quando o limite voltar a funcionar.
  it.fails('estourar a memória é contido', async () => {
    const mem = await Sandbox.create(
      `vtt.on('m', () => { let n = null; for (let i = 0; i < 400000; i++) n = { n, i }; });`,
      't.js',
      host(),
      meta,
      {
        memoryBytes: 8 * 1024 * 1024,
        cpuMs: 2000,
        callTimeoutMs: 1000,
        totalTimeoutMs: 3000,
        maxPending: 5,
      },
    );
    try {
      await expect(mem.emit('m', {})).rejects.toThrow(/mem/i);
    } finally {
      mem.dispose();
    }
  });

  it('estourar a pilha é contido', async () => {
    const stack = await Sandbox.create(
      `function f() { return f() + 1; } vtt.on('s', () => f());`,
      't.js',
      host(),
      meta,
    );
    await expect(stack.emit('s', {})).rejects.toThrow(SandboxError);
    stack.dispose();
    // Uma máquina nova continua funcionando.
    const logs: string[] = [];
    const fresh = await Sandbox.create(
      `vtt.on('o', () => console.log('ok'));`,
      't.js',
      host([], logs),
      meta,
    );
    await fresh.emit('o', {});
    expect(logs).toEqual(['info:ok']);
    fresh.dispose();
  });

  it('erro de sintaxe falha ao criar', async () => {
    await expect(Sandbox.create('vtt.on(', 't.js', host(), meta)).rejects.toThrow(SandboxError);
  });
});

describe('rede dos módulos', () => {
  it('reconhece endereços internos', () => {
    for (const a of [
      '127.0.0.1',
      '10.1.2.3',
      '192.168.0.1',
      '172.16.5.5',
      '169.254.169.254',
      '::1',
      'fd00::1',
      '::ffff:127.0.0.1',
      '0.0.0.0',
    ]) {
      expect(isInternalAddress(a), a).toBe(true);
    }
    for (const a of ['8.8.8.8', '1.1.1.1', '2606:4700:4700::1111']) {
      expect(isInternalAddress(a), a).toBe(false);
    }
  });

  it('recusa o que não é https para um host aprovado', async () => {
    const hosts = ['api.exemplo.com', '*.discord.com'];
    const cases = [
      'http://api.exemplo.com/x',
      'https://outro.com/x',
      'https://discord.com/x',
      'https://127.0.0.1/x',
      'https://api.exemplo.com:8443/x',
      'https://user:senha@api.exemplo.com/x',
      'ftp://api.exemplo.com/x',
    ];
    for (const url of cases) {
      await expect(moduleFetch(url, {}, hosts), url).rejects.toThrow(NetError);
    }
  });
});
