/**
 * Pacotes instalados pela administração (M8). A fonte da verdade é a tabela
 * `installed_packages` mais o zip no armazenamento; cada processo descompacta
 * num cache local endereçado pelo sha256 e recarrega os registries quando
 * outro processo avisa pelo Redis. Nada exige reiniciar o servidor.
 */
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, readdir, rename, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { Readable } from 'node:stream';
import { and, eq, sql } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import {
  MANIFEST_FILES,
  compareVersions,
  localize,
  type InstalledPackageDto,
  type Localized,
  type PackageKind,
  type PackageOrigin,
  type PackageReportDto,
} from '@vttrpg/shared';
import type { Config } from '../config.js';
import type { AppContext } from '../context.js';
import type { Database } from '../db/client.js';
import { campaignModules, campaigns, installedPackages, users } from '../db/schema.js';
import type { InstalledPackageRow } from '../db/schema.js';
import { AppError, badRequest, conflict, notFound } from '../http/errors.js';
import { ModuleRegistry } from '../modules/registry.js';
import { PackRegistry } from '../packs/registry.js';
import type { Storage } from '../storage/storage.js';
import { SystemRegistry } from '../systems/registry.js';
import {
  detectPackage,
  readPackageZip,
  sha256,
  writePackageFiles,
  type PackageFiles,
} from './format.js';

export interface PackageSet {
  systems: SystemRegistry;
  modules: ModuleRegistry;
  packs: PackRegistry;
}

interface Deps {
  config: Config;
  db: Database;
  redis: Redis;
  storage: Storage;
}

/** Visão comum de um pacote em qualquer registry. */
interface Entry {
  kind: PackageKind;
  id: string;
  dir: string;
  name: Localized;
  version: string | null;
  status: string;
  errors: string[];
  capabilities: string[];
}

export function entriesOf(set: PackageSet): Entry[] {
  const out: Entry[] = [];
  for (const s of set.systems.entries()) {
    out.push({
      kind: 'system',
      id: s.summary.id,
      dir: s.dir,
      name: s.summary.name,
      version: s.summary.version,
      status: s.summary.status,
      errors: s.summary.errors,
      capabilities: [],
    });
  }
  for (const m of set.modules.list()) {
    out.push({
      kind: 'module',
      id: m.id,
      dir: m.dir,
      name: m.manifest?.name ?? m.id,
      version: m.manifest?.version ?? null,
      status: m.status,
      errors: m.errors,
      capabilities: m.manifest?.capabilities.map((c) => c.id) ?? [],
    });
  }
  for (const p of set.packs.list()) {
    if (p.moduleId) continue; // pacote de módulo aparece com o módulo
    const invalid = [...p.entries.values()].filter((e) => e.error).length;
    out.push({
      kind: 'pack',
      id: p.id,
      dir: p.dir,
      name: p.manifest?.name ?? p.id,
      version: p.manifest?.version ?? null,
      status: p.status,
      errors: invalid ? [...p.errors, `${invalid} entradas inválidas`] : p.errors,
      capabilities: [],
    });
  }
  return out;
}

const USABLE = new Set(['ok', 'disabled']);

export class PackageManager {
  private rows: InstalledPackageRow[] = [];
  private ctx: AppContext | null = null;
  private sub: Redis | null = null;
  private chain: Promise<unknown> = Promise.resolve();
  /** Chamado depois de cada recarga (tempo real invalida módulos e avisa clientes). */
  onReload: (() => void) | null = null;
  /** Avisos de pacotes que não puderam ser carregados. */
  log: (msg: string) => void = () => undefined;

  constructor(private readonly deps: Deps) {}

  get cacheDir(): string {
    return this.deps.config.PACKAGES_CACHE_DIR;
  }

  private get channel(): string {
    return `vtt-pkg:${this.deps.config.NODE_ENV}`;
  }

  bundledDir(kind: PackageKind): string {
    const c = this.deps.config;
    return kind === 'system' ? c.SYSTEMS_DIR : kind === 'module' ? c.MODULES_DIR : c.PACKS_DIR;
  }

  private rootOf(row: Pick<InstalledPackageRow, 'sha256'>): string {
    return join(this.cacheDir, row.sha256);
  }

  private roots(kind: PackageKind, rows: InstalledPackageRow[], extra?: Extra): string[] {
    const list = [
      this.bundledDir(kind),
      ...rows.filter((r) => r.kind === kind).map((r) => this.rootOf(r)),
    ];
    if (extra?.kind === kind) list.push(extra.root);
    return list;
  }

  /** Monta os três registries para um conjunto de pacotes instalados. */
  async build(rows: InstalledPackageRow[], extra?: Extra): Promise<PackageSet> {
    const c = this.deps.config;
    const systems = await SystemRegistry.load(this.roots('system', rows, extra));
    const modules = await ModuleRegistry.load(this.roots('module', rows, extra), {
      allowServer: c.MODULES_ALLOW_SERVER,
      allowNet: c.MODULES_ALLOW_NET,
    });
    const packs = await PackRegistry.load(
      this.roots('pack', rows, extra),
      systems,
      modules.packDirs(),
    );
    return { systems, modules, packs };
  }

  /** Primeira carga, antes de existir o contexto. */
  async load(): Promise<PackageSet> {
    this.rows = await this.readyRows();
    return this.build(this.rows);
  }

  /** Liga ao contexto (para trocar os registries) e passa a ouvir os outros processos. */
  attach(ctx: AppContext): void {
    this.ctx = ctx;
    this.sub = this.deps.redis.duplicate({ enableOfflineQueue: true });
    this.sub.on('error', () => undefined);
    this.sub.on('message', () => void this.reload().catch(() => undefined));
    void this.sub.subscribe(this.channel).catch(() => undefined);
  }

  close(): void {
    this.sub?.disconnect();
    this.sub = null;
  }

  /** Relê a tabela, garante o cache e troca os registries de uma vez (serializado). */
  reload(): Promise<void> {
    const run = this.chain.then(async () => {
      const rows = await this.readyRows();
      const set = await this.build(rows);
      this.rows = rows;
      if (this.ctx) {
        this.ctx.systems = set.systems;
        this.ctx.modules = set.modules;
        this.ctx.packs = set.packs;
      }
      await this.prune();
      this.onReload?.();
    });
    this.chain = run.catch(() => undefined);
    return run;
  }

  /** Linhas cujo pacote está no cache (baixa do armazenamento o que faltar). */
  private async readyRows(): Promise<InstalledPackageRow[]> {
    let rows: InstalledPackageRow[];
    try {
      rows = await this.deps.db.select().from(installedPackages);
    } catch (err) {
      // Banco fora do ar ou migração pendente: segue só com os embutidos.
      this.log(`Pacotes instalados não lidos: ${(err as Error).message}`);
      return [];
    }
    const ready: InstalledPackageRow[] = [];
    for (const row of rows) {
      try {
        await this.ensureCached(row);
        ready.push(row);
      } catch (err) {
        this.log(`Pacote ${row.kind}:${row.packageId} indisponível: ${(err as Error).message}`);
      }
    }
    return ready;
  }

  private async ensureCached(row: InstalledPackageRow): Promise<void> {
    const root = this.rootOf(row);
    if (existsSync(join(root, row.packageId, MANIFEST_FILES[row.kind]))) return;
    const obj = await this.deps.storage.get(row.storageKey);
    if (!obj) throw new Error('zip ausente no armazenamento');
    const buf = await readAll(obj.body, this.deps.config.PACKAGE_MAX_BYTES);
    if (sha256(buf) !== row.sha256) throw new Error('sha256 do zip não confere');
    const files = await readPackageZip(buf, this.deps.config.PACKAGE_MAX_BYTES);
    const tmp = await this.tempRoot();
    await writePackageFiles(files, join(tmp, row.packageId));
    await this.promote(tmp, root);
  }

  private async tempRoot(): Promise<string> {
    const dir = join(this.cacheDir, `.tmp-${randomUUID()}`);
    await mkdir(dir, { recursive: true });
    return dir;
  }

  /** Move uma pasta temporária para o lugar definitivo (imutável: se já existe, fica a que está). */
  private async promote(tmp: string, root: string): Promise<void> {
    if (existsSync(root)) {
      await rm(tmp, { recursive: true, force: true });
      return;
    }
    try {
      await rename(tmp, root);
    } catch {
      await rm(tmp, { recursive: true, force: true });
    }
  }

  /** Apaga do cache o que nenhuma linha usa (e temporários esquecidos). */
  private async prune(): Promise<void> {
    const keep = new Set(this.rows.map((r) => r.sha256));
    let names: string[];
    try {
      names = await readdir(this.cacheDir);
    } catch {
      return;
    }
    for (const name of names) {
      if (keep.has(name)) continue;
      const stale =
        name.startsWith('.check-') || name.startsWith('.tmp-')
          ? Date.now() - ((await stat(join(this.cacheDir, name)).catch(() => null))?.mtimeMs ?? 0) >
            3600_000
          : /^[a-f0-9]{64}$/.test(name);
      if (stale) {
        await rm(join(this.cacheDir, name), { recursive: true, force: true }).catch(
          () => undefined,
        );
      }
    }
  }

  /** Origem do pacote em uso agora. */
  originOf(kind: PackageKind, id: string): PackageOrigin | null {
    const row = this.rows.find((r) => r.kind === kind && r.packageId === id);
    if (row) return 'installed';
    const entry = this.ctx ? entriesOf(this.ctx).find((e) => e.kind === kind && e.id === id) : null;
    return entry ? 'bundled' : null;
  }

  installedRow(kind: PackageKind, id: string): InstalledPackageRow | undefined {
    return this.rows.find((r) => r.kind === kind && r.packageId === id);
  }

  private async bundledVersion(kind: PackageKind, id: string): Promise<string | null> {
    try {
      const raw = await readFile(join(this.bundledDir(kind), id, MANIFEST_FILES[kind]), 'utf8');
      const v = (JSON.parse(raw) as { version?: unknown }).version;
      return typeof v === 'string' ? v : null;
    } catch {
      return null;
    }
  }

  /** Verifica um zip como se fosse instalado agora, sem gravar nada. */
  async check(buf: Buffer): Promise<Checked> {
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
      sha256: sha256(buf),
      size: buf.length,
      files: 0,
      replaces: null,
    };
    let files: PackageFiles;
    try {
      files = await readPackageZip(buf, this.deps.config.PACKAGE_MAX_BYTES);
    } catch (err) {
      report.errors.push(err instanceof AppError ? err.message : 'Arquivo não é um zip válido');
      return { report, root: null };
    }
    report.files = files.size;
    const found = detectPackage(files);
    if ('error' in found) {
      report.errors.push(found.error);
      return { report, root: null };
    }
    report.kind = found.kind;
    report.id = found.id;

    await mkdir(this.cacheDir, { recursive: true });
    const root = join(this.cacheDir, `.check-${randomUUID()}`);
    await writePackageFiles(files, join(root, found.id));
    try {
      const others = this.rows.filter((r) => !(r.kind === found.kind && r.packageId === found.id));
      const candidate = await this.build(others, { kind: found.kind, root });
      const entry = entriesOf(candidate).find((e) => e.kind === found.kind && e.id === found.id);
      if (!entry) {
        report.errors.push('O manifesto não pôde ser lido');
      } else {
        report.name = entry.name;
        report.version = entry.version;
        report.status = entry.status;
        report.errors.push(...entry.errors);
        report.capabilities = entry.capabilities;
        report.ok = USABLE.has(entry.status) && entry.dir.startsWith(root);
        if (entry.status === 'disabled') {
          report.warnings.push('Instalado, mas desligado pela configuração do servidor');
        }
      }
      this.compareWithCurrent(candidate, found, report);
    } catch (err) {
      await rm(root, { recursive: true, force: true });
      throw err;
    }
    return { report, root };
  }

  /** Avisos sobre o que muda em relação ao que está em uso. */
  private compareWithCurrent(
    candidate: PackageSet,
    target: { kind: PackageKind; id: string },
    report: PackageReportDto,
  ): void {
    if (!this.ctx) return;
    const current = entriesOf(this.ctx);
    const now = current.find((e) => e.kind === target.kind && e.id === target.id);
    if (now) {
      report.replaces = {
        version: now.version,
        origin: this.originOf(target.kind, target.id) ?? 'bundled',
      };
      if (now.version && report.version && compareVersions(report.version, now.version) < 0) {
        report.warnings.push(`Versão mais antiga que a atual (${now.version})`);
      }
    }
    report.warnings.push(...breakage(current, entriesOf(candidate), target));
  }

  /** Instala ou atualiza a partir de um zip já em memória. */
  async install(buf: Buffer, source: string, userId: number | null): Promise<PackageReportDto> {
    const { report, root } = await this.check(buf);
    if (!report.ok || !root || !report.kind || !report.id || !report.version) {
      if (root) await rm(root, { recursive: true, force: true });
      throw new AppError(400, 'invalid_package', report.errors[0] ?? 'Pacote recusado', report);
    }
    const kind = report.kind;
    const id = report.id;
    const sha = report.sha256!;
    const key = `packages/${sha}.zip`;
    await this.deps.storage.put(key, buf, 'application/zip');
    await this.promote(root, this.rootOf({ sha256: sha }));

    const previous = await this.deps.db
      .select()
      .from(installedPackages)
      .where(and(eq(installedPackages.kind, kind), eq(installedPackages.packageId, id)));
    await this.deps.db.transaction(async (tx) => {
      await tx
        .delete(installedPackages)
        .where(and(eq(installedPackages.kind, kind), eq(installedPackages.packageId, id)));
      await tx.insert(installedPackages).values({
        kind,
        packageId: id,
        version: report.version!,
        sha256: sha,
        size: buf.length,
        storageKey: key,
        source: source.slice(0, 1000),
        installedBy: userId,
      });
    });
    for (const old of previous) await this.dropZipIfUnused(old);
    await this.changed();
    return report;
  }

  /** Remove um pacote instalado (o embutido de mesmo id, se houver, volta a valer). */
  async uninstall(kind: PackageKind, id: string, force = false): Promise<{ restored: boolean }> {
    const row = this.rows.find((r) => r.kind === kind && r.packageId === id);
    if (!row) {
      const bundled = await this.bundledVersion(kind, id);
      throw bundled
        ? badRequest('Pacote embutido: para tirar, remova a pasta no servidor')
        : notFound('Pacote não instalado');
    }
    const candidate = await this.build(this.rows.filter((r) => r !== row));
    const restored = !!entriesOf(candidate).find((e) => e.kind === kind && e.id === id);
    if (kind === 'system') {
      const used = await this.deps.db
        .select({ id: campaigns.id, name: campaigns.name })
        .from(campaigns)
        .where(eq(campaigns.systemId, id));
      if (used.length && !candidate.systems.usable(id)) {
        throw conflict(
          `${used.length} campanha(s) usam este sistema e não há versão embutida para voltar`,
          { campaigns: used.slice(0, 50) },
        );
      }
    }
    if (kind === 'module' && !restored && !force) {
      const [n] = await this.deps.db
        .select({ n: sql<number>`count(*)` })
        .from(campaignModules)
        .where(and(eq(campaignModules.moduleId, id), eq(campaignModules.enabled, true)));
      if (Number(n?.n ?? 0) > 0) {
        throw conflict(`Ativo em ${Number(n!.n)} campanha(s): confirme para remover mesmo assim`, {
          campaigns: Number(n!.n),
        });
      }
    }
    await this.deps.db.delete(installedPackages).where(eq(installedPackages.id, row.id));
    await this.dropZipIfUnused(row);
    await this.changed();
    return { restored };
  }

  private async dropZipIfUnused(row: InstalledPackageRow): Promise<void> {
    const [still] = await this.deps.db
      .select({ id: installedPackages.id })
      .from(installedPackages)
      .where(eq(installedPackages.sha256, row.sha256))
      .limit(1);
    if (!still) await this.deps.storage.delete(row.storageKey).catch(() => undefined);
  }

  /** Recarrega aqui e avisa os outros processos. */
  private async changed(): Promise<void> {
    await this.reload();
    await this.deps.redis.publish(this.channel, String(Date.now())).catch(() => undefined);
  }

  /** Lista para a administração: embutidos e instalados, com uso nas campanhas. */
  async list(locale = 'pt-BR'): Promise<InstalledPackageDto[]> {
    if (!this.ctx) return [];
    const [sysUse, modUse, people] = await Promise.all([
      this.deps.db
        .select({ id: campaigns.systemId, n: sql<number>`count(*)` })
        .from(campaigns)
        .groupBy(campaigns.systemId),
      this.deps.db
        .select({ id: campaignModules.moduleId, n: sql<number>`count(*)` })
        .from(campaignModules)
        .where(eq(campaignModules.enabled, true))
        .groupBy(campaignModules.moduleId),
      this.deps.db.select({ id: users.id, name: users.displayName }).from(users),
    ]);
    const names = new Map(people.map((p) => [p.id, p.name]));
    const out: InstalledPackageDto[] = [];
    for (const e of entriesOf(this.ctx)) {
      const row = this.installedRow(e.kind, e.id);
      const usedBy =
        e.kind === 'system'
          ? Number(sysUse.find((u) => u.id === e.id)?.n ?? 0)
          : e.kind === 'module'
            ? Number(modUse.find((u) => u.id === e.id)?.n ?? 0)
            : 0;
      out.push({
        kind: e.kind,
        id: e.id,
        name: localize(e.name, locale),
        version: e.version,
        status: e.status,
        errors: e.errors,
        origin: row ? 'installed' : 'bundled',
        bundledVersion: row ? await this.bundledVersion(e.kind, e.id) : e.version,
        installed: row
          ? {
              version: row.version,
              sha256: row.sha256,
              size: row.size,
              source: row.source,
              installedAt: row.installedAt.toISOString(),
              installedBy: row.installedBy ? (names.get(row.installedBy) ?? null) : null,
            }
          : null,
        usedBy,
      });
    }
    return out.sort((a, b) => a.kind.localeCompare(b.kind) || a.id.localeCompare(b.id));
  }

  /** Versões em uso agora, por tipo e id (para o catálogo). */
  current(): Map<string, { version: string | null; origin: PackageOrigin }> {
    const out = new Map<string, { version: string | null; origin: PackageOrigin }>();
    if (!this.ctx) return out;
    for (const e of entriesOf(this.ctx)) {
      out.set(`${e.kind}:${e.id}`, {
        version: e.version,
        origin: this.installedRow(e.kind, e.id) ? 'installed' : 'bundled',
      });
    }
    return out;
  }
}

interface Extra {
  kind: PackageKind;
  root: string;
}

export interface Checked {
  report: PackageReportDto;
  /** Pasta temporária com o pacote descompactado (o chamador apaga ou promove). */
  root: string | null;
}

/** Pacotes que funcionavam e deixariam de funcionar com a mudança. */
export function breakage(
  before: Entry[],
  after: Entry[],
  target?: { kind: PackageKind; id: string },
): string[] {
  const out: string[] = [];
  for (const b of before) {
    if (target && b.kind === target.kind && b.id === target.id) continue;
    if (!USABLE.has(b.status)) continue;
    const a = after.find((x) => x.kind === b.kind && x.id === b.id);
    if (!a) out.push(`${b.kind} '${b.id}' deixaria de existir`);
    else if (!USABLE.has(a.status)) {
      out.push(`${b.kind} '${b.id}' deixaria de funcionar: ${a.errors[0] ?? a.status}`);
    }
  }
  return out;
}

async function readAll(body: Readable, max: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of body) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
    size += buf.length;
    if (size > max) throw new Error('zip grande demais');
    chunks.push(buf);
  }
  return Buffer.concat(chunks);
}
