/**
 * Sistemas instalados (RN-020/RN-025/RN-026). Lidos uma vez na subida do
 * servidor a partir de `SYSTEMS_DIR/<id>/system.json` e dos pacotes instalados (M8). Um sistema inválido,
 * incompatível com o núcleo ou com dependência faltando aparece na lista com
 * o motivo, mas não pode ser usado por campanhas.
 */
import {
  CORE_VERSION,
  SystemManifestSchema,
  isPlatformCompatible,
  satisfies,
  type SystemManifest,
  type SystemSummaryDto,
} from '@vttrpg/shared';
import { scanRoots } from '../lib/roots.js';

export interface InstalledSystem {
  summary: SystemSummaryDto;
  manifest: SystemManifest | null;
  /** Pasta de onde veio (vazia em `inspect` isolado). */
  dir: string;
}

export class SystemRegistry {
  private constructor(private readonly systems: Map<string, InstalledSystem>) {}

  static async load(roots: string | readonly string[]): Promise<SystemRegistry> {
    const found = new Map<string, InstalledSystem>();
    for (const f of await scanRoots(roots, 'system.json')) {
      const sys = SystemRegistry.inspect(f.folder, f.raw);
      sys.dir = f.dir;
      found.set(f.folder, sys);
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
      dir: '',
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
      dir: '',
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

  /** Sistemas com manifesto e pasta (para administração e verificação). */
  entries(): InstalledSystem[] {
    return [...this.systems.values()];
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
