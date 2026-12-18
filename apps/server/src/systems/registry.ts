/**
 * Sistemas instalados (RN-020/RN-025/RN-026). Lidos uma vez na subida do
 * servidor a partir de `SYSTEMS_DIR/<id>/system.json`. Um sistema inválido,
 * incompatível com o núcleo ou com dependência faltando aparece na lista com
 * o motivo, mas não pode ser usado por campanhas.
 */
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  CORE_VERSION,
  SystemManifestSchema,
  isPlatformCompatible,
  satisfies,
  type SystemManifest,
  type SystemSummaryDto,
} from '@vttrpg/shared';

export interface InstalledSystem {
  summary: SystemSummaryDto;
  manifest: SystemManifest | null;
}

export class SystemRegistry {
  private constructor(private readonly systems: Map<string, InstalledSystem>) {}

  static async load(dir: string): Promise<SystemRegistry> {
    const found = new Map<string, InstalledSystem>();
    let entries: string[];
    try {
      entries = (await readdir(dir, { withFileTypes: true }))
        .filter((e) => e.isDirectory())
        .map((e) => e.name)
        .sort();
    } catch {
      return new SystemRegistry(found);
    }
    for (const folder of entries) {
      let raw: string;
      try {
        raw = await readFile(join(dir, folder, 'system.json'), 'utf8');
      } catch {
        continue; // pasta sem manifesto (ex.: README)
      }
      found.set(folder, SystemRegistry.inspect(folder, raw));
    }
    // Dependências só depois de conhecer todos.
    for (const sys of found.values()) {
      const m = sys.manifest;
      if (!m || sys.summary.status !== 'ok') continue;
      for (const dep of m.dependencies) {
        const other = found.get(dep.id);
        if (!other?.manifest || other.summary.status !== 'ok') {
          sys.summary.status = 'missing-dependency';
          sys.summary.errors.push(`Depende de '${dep.id}', que não está disponível`);
        } else if (!satisfies(other.manifest.version, dep.version)) {
          sys.summary.status = 'missing-dependency';
          sys.summary.errors.push(
            `Depende de '${dep.id}' ${dep.version}, instalado ${other.manifest.version}`,
          );
        }
      }
    }
    return new SystemRegistry(found);
  }

  /** Valida um manifesto (sem dependências). Exposto para testes. */
  static inspect(folder: string, raw: string): InstalledSystem {
    const invalid = (errors: string[]): InstalledSystem => ({
      manifest: null,
      summary: {
        id: folder,
        name: folder,
        description: null,
        author: null,
        version: null,
        minPlatformVersion: null,
        license: null,
        attribution: null,
        status: 'invalid',
        errors,
        actorTypes: [],
      },
    });
    let json: unknown;
    try {
      json = JSON.parse(raw);
    } catch (err) {
      return invalid([`system.json não é JSON válido: ${(err as Error).message}`]);
    }
    const parsed = SystemManifestSchema.safeParse(json);
    if (!parsed.success) {
      return invalid(
        parsed.error.issues
          .slice(0, 10)
          .map((i) => `${i.path.join('.') || '(raiz)'}: ${i.message}`),
      );
    }
    const m = parsed.data;
    const errors: string[] = [];
    let status: SystemSummaryDto['status'] = 'ok';
    if (m.id !== folder) {
      status = 'invalid';
      errors.push(`O id '${m.id}' precisa ser igual ao nome da pasta '${folder}'`);
    } else if (!isPlatformCompatible(m.minPlatformVersion)) {
      status = 'incompatible';
      errors.push(`Exige o núcleo ${m.minPlatformVersion}; este é ${CORE_VERSION}`);
    }
    return {
      manifest: m,
      summary: {
        id: folder,
        name: m.name,
        description: m.description ?? null,
        author: m.author,
        version: m.version,
        minPlatformVersion: m.minPlatformVersion,
        license: m.license ?? null,
        attribution: m.attribution ?? null,
        status,
        errors,
        actorTypes: m.actorTypes.map((t) => ({ id: t.id, label: t.label })),
      },
    };
  }

  list(): SystemSummaryDto[] {
    return [...this.systems.values()].map((s) => s.summary);
  }

  get(id: string): InstalledSystem | undefined {
    return this.systems.get(id);
  }

  /** Manifesto pronto para uso, ou null se ausente/inválido/incompatível. */
  usable(id: string): SystemManifest | null {
    const s = this.systems.get(id);
    return s?.manifest && s.summary.status === 'ok' ? s.manifest : null;
  }
}
