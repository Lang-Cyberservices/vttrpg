/**
 * Pacotes de conteúdo instalados (RN-081, RN-084). Lidos uma vez na subida a
 * partir de `PACKS_DIR/<id>/pack.json`, como os sistemas. Um pacote com
 * problema aparece com o motivo; uma entrada inválida aparece com erro e não
 * pode ser importada, sem derrubar o resto do pacote.
 */
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import {
  CORE_VERSION,
  PackEntrySchema,
  PackManifestSchema,
  canonicalJson,
  isPlatformCompatible,
  resolveSystem,
  satisfies,
  validateEntryContent,
  type EntryContent,
  type EntryTarget,
  type PackManifest,
} from '@vttrpg/shared';
import type { SystemRegistry } from '../systems/registry.js';

export type PackStatus = 'ok' | 'invalid' | 'incompatible' | 'missing-dependency';

export interface PackEntryLoaded {
  key: string;
  name: string;
  folder: string | null;
  image: string | null;
  content: EntryContent;
  hash: string;
  error: string | null;
}

export interface InstalledPack {
  id: string;
  dir: string;
  status: PackStatus;
  errors: string[];
  manifest: PackManifest | null;
  entries: Map<string, PackEntryLoaded>;
  /** Módulo de conteúdo que trouxe o pacote: só vale onde o módulo está ativo. */
  moduleId: string | null;
}

/** Hash do conteúdo de uma entrada (nome incluído): muda quando a origem muda (RN-083). */
export function contentHash(name: string, content: EntryContent): string {
  return createHash('sha256').update(canonicalJson({ name, content })).digest('hex');
}

export class PackRegistry {
  private constructor(private readonly packs: Map<string, InstalledPack>) {}

  static empty(): PackRegistry {
    return new PackRegistry(new Map());
  }

  static async load(
    dir: string,
    systems: SystemRegistry,
    /** Pacotes de módulos de conteúdo (pasta do pacote e módulo dono). */
    moduleDirs: { dir: string; moduleId: string }[] = [],
  ): Promise<PackRegistry> {
    const found = new Map<string, InstalledPack>();
    let folders: string[] = [];
    try {
      folders = (await readdir(dir, { withFileTypes: true }))
        .filter((e) => e.isDirectory())
        .map((e) => e.name)
        .sort();
    } catch {
      /* sem pasta de pacotes: só os dos módulos */
    }
    for (const folder of folders) {
      let raw: string;
      try {
        raw = await readFile(join(dir, folder, 'pack.json'), 'utf8');
      } catch {
        continue;
      }
      found.set(folder, PackRegistry.inspect(folder, join(dir, folder), raw, systems));
    }
    for (const m of moduleDirs) {
      const folder = basename(m.dir);
      let raw: string;
      try {
        raw = await readFile(join(m.dir, 'pack.json'), 'utf8');
      } catch {
        continue;
      }
      const pack = PackRegistry.inspect(folder, m.dir, raw, systems);
      pack.moduleId = m.moduleId;
      if (found.has(folder)) {
        pack.status = 'invalid';
        pack.errors.push(`Já existe um pacote '${folder}' instalado`);
        found.set(`${m.moduleId}/${folder}`, pack);
        continue;
      }
      found.set(folder, pack);
    }
    for (const pack of found.values()) {
      if (!pack.manifest || pack.status !== 'ok') continue;
      for (const dep of pack.manifest.dependencies) {
        const other = found.get(dep.id);
        if (!other?.manifest || other.status !== 'ok') {
          pack.status = 'missing-dependency';
          pack.errors.push(`Depende do pacote '${dep.id}', que não está disponível`);
        } else if (!satisfies(other.manifest.version, dep.version)) {
          pack.status = 'missing-dependency';
          pack.errors.push(
            `Depende de '${dep.id}' ${dep.version}, instalado ${other.manifest.version}`,
          );
        }
      }
    }
    return new PackRegistry(found);
  }

  /** Valida um pacote (sem dependências entre pacotes). Exposto para testes. */
  static inspect(folder: string, dir: string, raw: string, systems: SystemRegistry): InstalledPack {
    const pack: InstalledPack = {
      id: folder,
      dir,
      status: 'invalid',
      errors: [],
      manifest: null,
      entries: new Map(),
      moduleId: null,
    };
    let json: unknown;
    try {
      json = JSON.parse(raw);
    } catch (err) {
      pack.errors.push(`pack.json não é JSON válido: ${(err as Error).message}`);
      return pack;
    }
    const parsed = PackManifestSchema.safeParse(json);
    if (!parsed.success) {
      pack.errors.push(
        ...parsed.error.issues
          .slice(0, 10)
          .map((i) => `${i.path.join('.') || '(raiz)'}: ${i.message}`),
      );
      return pack;
    }
    const m = parsed.data;
    pack.manifest = m;
    if (m.id !== folder) {
      pack.errors.push(`O id '${m.id}' precisa ser igual ao nome da pasta '${folder}'`);
      return pack;
    }
    pack.status = 'ok';
    if (!isPlatformCompatible(m.minPlatformVersion)) {
      pack.status = 'incompatible';
      pack.errors.push(`Exige o núcleo ${m.minPlatformVersion}; este é ${CORE_VERSION}`);
    }

    let target: EntryTarget | null = null;
    if (m.system) {
      const sys = systems.usable(m.system.id);
      if (!sys) {
        pack.status = 'missing-dependency';
        pack.errors.push(`Precisa do sistema '${m.system.id}', que não está disponível`);
      } else if (!satisfies(sys.version, m.system.version)) {
        pack.status = 'missing-dependency';
        pack.errors.push(
          `Precisa de '${m.system.id}' ${m.system.version}, instalado ${sys.version}`,
        );
      } else {
        target = resolveSystem(sys, null);
      }
    }

    let invalid = 0;
    m.entries.forEach((rawEntry, i) => {
      const e = PackEntrySchema.safeParse(rawEntry);
      if (!e.success) {
        invalid++;
        if (invalid <= 5) {
          const issue = e.error.issues[0]!;
          pack.errors.push(`entries.${i}.${issue.path.join('.')}: ${issue.message}`);
        }
        return;
      }
      const { key, name, image, folder: entryFolder, ...content } = e.data;
      const checked =
        m.system && !target
          ? { content: null, error: 'Sistema do pacote indisponível' }
          : validateEntryContent(content as EntryContent, target);
      let img = image ?? null;
      if (img && !existsSync(join(dir, 'images', img))) {
        pack.errors.push(`Imagem '${img}' da entrada '${key}' não existe`);
        img = null;
      }
      const finalContent = checked.content ?? (content as EntryContent);
      pack.entries.set(key, {
        key,
        name,
        folder: entryFolder ?? null,
        image: img,
        content: finalContent,
        hash: contentHash(name, finalContent),
        error: checked.error,
      });
    });
    if (invalid > 5) pack.errors.push(`… e mais ${invalid - 5} entradas inválidas`);
    return pack;
  }

  list(): InstalledPack[] {
    return [...this.packs.values()];
  }

  get(id: string): InstalledPack | undefined {
    return this.packs.get(id);
  }

  /**
   * Pacote utilizável por uma campanha deste sistema (ou independente). Um
   * pacote de módulo só vale com o módulo ativo na campanha.
   */
  usableFor(
    id: string,
    systemId: string,
    modules: ReadonlySet<string> = new Set(),
  ): InstalledPack | null {
    const p = this.packs.get(id);
    if (!p?.manifest || p.status !== 'ok') return null;
    if (p.moduleId && !modules.has(p.moduleId)) return null;
    if (p.manifest.system && p.manifest.system.id !== systemId) return null;
    return p;
  }
}
