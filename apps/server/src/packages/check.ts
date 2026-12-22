/**
 * Teste de compatibilidade de um pacote (M8), sem banco nem servidor: o que a
 * CLI `vttrpg check`, o CI do catálogo e `compat.test.ts` rodam. Carrega o
 * pacote com os mesmos registries do servidor, contra o núcleo atual, e roda
 * o código de servidor de um módulo no sandbox com eventos sintéticos.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  MODULE_EVENTS,
  PUBLIC_API,
  hostAllowed,
  isPublicApiName,
  normalizeModuleSettings,
  type ModuleEventName,
  type ModuleEventPayloads,
  type PackageReportDto,
} from '@vttrpg/shared';
import { Sandbox, type SandboxHost } from '../modules/sandbox.js';
import type { InstalledModule } from '../modules/registry.js';
import { BUNDLED_MODULES_DIR, BUNDLED_PACKS_DIR, BUNDLED_SYSTEMS_DIR } from '../paths.js';
import { ModuleRegistry } from '../modules/registry.js';
import { PackRegistry } from '../packs/registry.js';
import { SystemRegistry } from '../systems/registry.js';
import {
  detectPackage,
  sha256,
  writePackageFiles,
  zipPackage,
  type PackageFiles,
} from './format.js';
import { entriesOf, type PackageSet } from './manager.js';

export interface CheckOptions {
  /** Raízes extras com sistemas, módulos e pacotes (depois das embutidas). */
  systems?: string[];
  modules?: string[];
  packs?: string[];
  /** Usa as pastas embutidas do repositório como base (padrão: sim). */
  bundled?: boolean;
  /** Roda o código de servidor de módulos no sandbox (padrão: sim). */
  smoke?: boolean;
}

const USABLE = new Set(['ok', 'disabled']);

export async function checkPackage(
  files: PackageFiles,
  opts: CheckOptions = {},
): Promise<PackageReportDto> {
  const zip = zipPackage(files);
  const report: PackageReportDto = {
    ok: false,
    kind: null,
    id: null,
    version: null,
    name: null,
    status: 'invalid',
    errors: [],
    warnings: [],
    capabilities: [],
    sha256: sha256(zip),
    size: zip.length,
    files: files.size,
    replaces: null,
  };
  const found = detectPackage(files);
  if ('error' in found) {
    report.errors.push(found.error);
    return report;
  }
  report.kind = found.kind;
  report.id = found.id;

  const tmp = await mkdtemp(join(tmpdir(), 'vttrpg-check-'));
  try {
    await writePackageFiles(files, join(tmp, found.id));
    const base = opts.bundled === false ? null : true;
    const roots = (kind: 'system' | 'module' | 'pack', bundledDir: string, extra?: string[]) => [
      ...(base ? [bundledDir] : []),
      ...(extra ?? []),
      ...(found.kind === kind ? [tmp] : []),
    ];
    const systems = await SystemRegistry.load(roots('system', BUNDLED_SYSTEMS_DIR, opts.systems));
    const modules = await ModuleRegistry.load(roots('module', BUNDLED_MODULES_DIR, opts.modules), {
      allowServer: true,
      allowNet: true,
    });
    const packs = await PackRegistry.load(
      roots('pack', BUNDLED_PACKS_DIR, opts.packs),
      systems,
      modules.packDirs(),
    );
    const set: PackageSet = { systems, modules, packs };
    const entry = entriesOf(set).find((e) => e.kind === found.kind && e.id === found.id);
    if (!entry || !entry.dir.startsWith(tmp)) {
      report.errors.push('O manifesto não pôde ser lido');
      return report;
    }
    report.name = entry.name;
    report.version = entry.version;
    report.status = entry.status;
    report.capabilities = entry.capabilities;
    report.errors.push(...entry.errors);
    report.ok = USABLE.has(entry.status);

    if (found.kind === 'system') {
      const sys = systems.get(found.id);
      if (sys?.manifest && !sys.manifest.license) report.warnings.push('Sistema sem licença');
    }
    if (found.kind === 'pack') checkPackEntries(set, found.id, report);
    if (found.kind === 'module') {
      const mod = modules.get(found.id)!;
      for (const p of mod.manifest?.packs ?? []) {
        const inner = packs.list().find((x) => x.moduleId === found.id && x.dir.endsWith(p));
        if (inner && inner.status !== 'ok') {
          report.ok = false;
          report.errors.push(`Pacote '${p}': ${inner.errors[0] ?? inner.status}`);
        }
      }
      if (report.ok && mod.serverCode && opts.smoke !== false) await smokeTest(mod, report);
    }
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
  return report;
}

/** Na publicação, uma entrada inválida é erro (no servidor ela só fica indisponível). */
function checkPackEntries(set: PackageSet, id: string, report: PackageReportDto): void {
  const pack = set.packs.get(id);
  if (!pack) return;
  // Entradas que nem passaram no formato ficam só nos erros do pacote.
  if (pack.errors.some((e) => e.startsWith('entries.') || e.startsWith('… e mais'))) {
    report.ok = false;
  }
  const bad = [...pack.entries.values()].filter((e) => e.error);
  if (bad.length) {
    report.ok = false;
    report.errors = report.errors.filter((e) => !/entradas inválidas$/.test(e));
    for (const e of bad.slice(0, 10)) report.errors.push(`Entrada '${e.key}': ${e.error}`);
    if (bad.length > 10) report.errors.push(`… e mais ${bad.length - 10} entradas inválidas`);
  }
  if (!pack.manifest?.license) report.warnings.push('Pacote sem licença');
  if (pack.entries.size === 0) report.warnings.push('Pacote sem entradas');
}

/** Dados de exemplo de cada evento, para o teste de fumaça. */
export const SAMPLE_EVENTS: { [K in ModuleEventName]: ModuleEventPayloads[K] } = {
  'actor.created': { actorId: 1, name: 'Exemplo', type: 'pc' },
  'actor.updated': { actorId: 1, tokenId: null, paths: ['pv.value'] },
  'actor.deleted': { actorId: 1 },
  'token.created': { tokenId: 1, sceneId: 1, actorId: 1, name: 'Exemplo' },
  'token.moved': { tokenId: 1, sceneId: 1, x: 100, y: 100, fromX: 50, fromY: 50 },
  'token.deleted': { tokenId: 1, sceneId: 1 },
  'roll.made': {
    messageId: 1,
    authorId: 1,
    authorName: 'Exemplo',
    label: 'Ataque',
    expression: '1d20+5',
    total: 25,
    dice: [{ faces: 20, value: 20, kept: true }],
    visibility: 'public',
  },
  'chat.message': {
    messageId: 2,
    authorId: 1,
    authorName: 'Exemplo',
    text: 'Olá',
    visibility: 'public',
  },
  'combat.started': { combatId: 1, sceneId: 1 },
  'combat.turn': {
    combatId: 1,
    sceneId: 1,
    round: 1,
    combatantId: 1,
    tokenId: 1,
    actorId: 1,
    name: 'Exemplo',
    hidden: false,
  },
  'combat.ended': { combatId: 1, sceneId: 1 },
  'item.used': { itemId: 1, actorId: 1, tokenId: 1, actionId: 'usar', name: 'Poção' },
  'effect.added': { effectId: 1, actorId: 1, tokenId: null, label: 'Caído', conditionId: null },
  'effect.removed': { effectId: 1 },
};

/**
 * Carrega o código de servidor e entrega um evento sintético de cada tipo que
 * ele escuta. A API é falsa: só confere nomes e capacidades. Laço, estouro de
 * tempo ou chamada fora das capacidades viram erro; exceções do próprio código
 * (que pode estranhar os dados falsos) viram aviso.
 */
async function smokeTest(mod: InstalledModule, report: PackageReportDto): Promise<void> {
  const manifest = mod.manifest!;
  const caps = new Set<string>(manifest.capabilities.map((c) => c.id));
  const hosts = manifest.capabilities.find((c) => c.id === 'net')?.hosts ?? [];
  const violations = new Set<string>();
  const store = new Map<string, unknown>();
  const deny = (msg: string) => {
    violations.add(msg);
    return new Error(msg);
  };
  const host: SandboxHost = {
    log: () => undefined,
    async call(name, args) {
      if (name === 'api') {
        const api = String(args[0]);
        if (!isPublicApiName(api)) throw deny(`'${api}' não faz parte da API pública`);
        const cap = PUBLIC_API[api].capability;
        if (!caps.has(cap)) {
          throw deny(`'${api}' exige a capacidade '${cap}', que o manifesto não declara`);
        }
        return {};
      }
      if (name === 'store.get' || name === 'store.set') {
        if (!caps.has('store')) throw deny(`vtt.store exige a capacidade 'store'`);
        if (name === 'store.get') return store.get(String(args[0])) ?? null;
        store.set(String(args[0]), args[1]);
        return null;
      }
      if (name === 'net.fetch') {
        if (!caps.has('net')) throw deny(`vtt.net exige a capacidade 'net'`);
        let h: string;
        try {
          h = new URL(String(args[0])).hostname;
        } catch {
          throw new Error('Endereço inválido');
        }
        if (!hostAllowed(h, hosts)) throw deny(`Host '${h}' fora da lista do manifesto`);
        return { status: 200, headers: {}, body: '' };
      }
      throw deny(`Chamada desconhecida '${name}'`);
    },
  };
  let box: Sandbox;
  try {
    box = await Sandbox.create(mod.serverCode!, `${mod.id}/${manifest.server}`, host, {
      moduleId: mod.id,
      settings: normalizeModuleSettings(manifest.settings, {}),
    });
  } catch (err) {
    report.ok = false;
    report.errors.push(`Código de servidor não carrega: ${(err as Error).message}`);
    return;
  }
  try {
    const listening = box.listening();
    if (!listening.length) report.warnings.push('O código de servidor não escuta nenhum evento');
    for (const ev of listening) {
      if (!(MODULE_EVENTS as readonly string[]).includes(ev)) {
        report.warnings.push(`Escuta '${ev}', que não é um evento do núcleo`);
        continue;
      }
      try {
        await box.emit(ev, {
          ...SAMPLE_EVENTS[ev as ModuleEventName],
          campaignId: 1,
          at: new Date(0).toISOString(),
        });
      } catch (err) {
        const msg = (err as Error).message;
        if (box.isTainted || /Tempo total|demorou demais/.test(msg)) {
          report.ok = false;
          report.errors.push(`Evento '${ev}': ${msg}`);
          break;
        }
        if (![...violations].some((v) => msg.includes(v))) {
          report.warnings.push(`Evento '${ev}' com dados de exemplo: ${msg}`);
        }
      }
    }
  } finally {
    box.dispose();
  }
  if (violations.size) {
    report.ok = false;
    report.errors.push(...violations);
  }
}
