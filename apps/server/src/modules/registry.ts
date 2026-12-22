/**
 * Módulos instalados (RN-110, RN-111, RN-113). Lidos uma vez na subida a
 * partir de `MODULES_DIR/<id>/module.json`, como sistemas e pacotes. Um
 * módulo com problema aparece com o motivo e não pode ser ativado.
 */
import { existsSync } from 'node:fs';
import { readdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import {
  API_VERSION,
  CORE_VERSION,
  ModuleManifestSchema,
  isApiCompatible,
  isPlatformCompatible,
  localize,
  satisfies,
  type ModuleInfoDto,
  type ModuleManifest,
  type ModuleStatus,
} from '@vttrpg/shared';

/** Tamanho máximo do código de servidor de um módulo. */
export const MAX_SERVER_CODE = 512 * 1024;

export interface InstalledModule {
  id: string;
  dir: string;
  status: ModuleStatus;
  errors: string[];
  manifest: ModuleManifest | null;
  /** Código de servidor já lido (só se o administrador permite). */
  serverCode: string | null;
}

export interface ModulePolicy {
  allowServer: boolean;
  allowNet: boolean;
}

export class ModuleRegistry {
  private constructor(private readonly modules: Map<string, InstalledModule>) {}

  static empty(): ModuleRegistry {
    return new ModuleRegistry(new Map());
  }

  static async load(dir: string, policy: ModulePolicy): Promise<ModuleRegistry> {
    const found = new Map<string, InstalledModule>();
    let folders: string[];
    try {
      folders = (await readdir(dir, { withFileTypes: true }))
        .filter((e) => e.isDirectory())
        .map((e) => e.name)
        .sort();
    } catch {
      return new ModuleRegistry(found);
    }
    for (const folder of folders) {
      let raw: string;
      try {
        raw = await readFile(join(dir, folder, 'module.json'), 'utf8');
      } catch {
        continue;
      }
      const mod = ModuleRegistry.inspect(folder, join(dir, folder), raw, policy);
      if (mod.status === 'ok' && mod.manifest?.server && policy.allowServer) {
        const file = join(mod.dir, mod.manifest.server);
        const info = await stat(file).catch(() => null);
        if (!info?.isFile()) {
          mod.status = 'invalid';
          mod.errors.push(`Código '${mod.manifest.server}' não existe`);
        } else if (info.size > MAX_SERVER_CODE) {
          mod.status = 'invalid';
          mod.errors.push(`Código maior que ${MAX_SERVER_CODE / 1024} KB`);
        } else {
          mod.serverCode = await readFile(file, 'utf8');
        }
      }
      found.set(folder, mod);
    }
    ModuleRegistry.resolveDependencies(found);
    return new ModuleRegistry(found);
  }

  /** Valida um módulo (sem dependências entre módulos). Exposto para testes. */
  static inspect(folder: string, dir: string, raw: string, policy: ModulePolicy): InstalledModule {
    const mod: InstalledModule = {
      id: folder,
      dir,
      status: 'invalid',
      errors: [],
      manifest: null,
      serverCode: null,
    };
    let json: unknown;
    try {
      json = JSON.parse(raw);
    } catch (err) {
      mod.errors.push(`module.json não é JSON válido: ${(err as Error).message}`);
      return mod;
    }
    const parsed = ModuleManifestSchema.safeParse(json);
    if (!parsed.success) {
      mod.errors.push(
        ...parsed.error.issues
          .slice(0, 10)
          .map((i) => `${i.path.join('.') || '(raiz)'}: ${i.message}`),
      );
      return mod;
    }
    const m = parsed.data;
    mod.manifest = m;
    if (m.id !== folder) {
      mod.errors.push(`O id '${m.id}' precisa ser igual ao nome da pasta '${folder}'`);
      return mod;
    }
    for (const p of m.panels) {
      if (!existsSync(join(dir, p.entry))) mod.errors.push(`Painel '${p.entry}' não existe`);
    }
    for (const p of m.packs) {
      if (!existsSync(join(dir, p, 'pack.json'))) mod.errors.push(`Pacote '${p}' não existe`);
    }
    if (mod.errors.length) return mod;

    mod.status = 'ok';
    if (!isPlatformCompatible(m.minPlatformVersion)) {
      mod.status = 'incompatible';
      mod.errors.push(`Exige o núcleo ${m.minPlatformVersion}; este é ${CORE_VERSION}`);
    }
    if (!isApiCompatible(m.apiVersion)) {
      mod.status = 'incompatible';
      mod.errors.push(`Exige a API ${m.apiVersion}; esta é ${API_VERSION}`);
    }
    if (mod.status !== 'ok') return mod;
    // O administrador decide pelo ambiente (RN-114).
    if (m.server && !policy.allowServer) {
      mod.status = 'disabled';
      mod.errors.push('O administrador não permite código de módulo no servidor');
    }
    if (m.capabilities.some((c) => c.id === 'net') && !policy.allowNet) {
      mod.status = 'disabled';
      mod.errors.push('O administrador não permite módulos acessarem a rede');
    }
    return mod;
  }

  /** Dependências (RN-113): repete até estabilizar, para cadeias de dependência. */
  private static resolveDependencies(found: Map<string, InstalledModule>): void {
    let changed = true;
    while (changed) {
      changed = false;
      for (const mod of found.values()) {
        if (!mod.manifest || mod.status !== 'ok') continue;
        for (const dep of mod.manifest.dependencies) {
          const other = found.get(dep.id);
          let problem: string | null = null;
          if (!other?.manifest || other.status !== 'ok') {
            problem = `Depende do módulo '${dep.id}', que não está disponível`;
          } else if (!satisfies(other.manifest.version, dep.version)) {
            problem = `Depende de '${dep.id}' ${dep.version}, instalado ${other.manifest.version}`;
          }
          if (problem) {
            mod.status = 'missing-dependency';
            mod.errors.push(problem);
            changed = true;
            break;
          }
        }
      }
    }
  }

  list(): InstalledModule[] {
    return [...this.modules.values()];
  }

  get(id: string): InstalledModule | undefined {
    return this.modules.get(id);
  }

  /** Módulo em condições de ser ativado. */
  usable(id: string): (InstalledModule & { manifest: ModuleManifest }) | null {
    const m = this.modules.get(id);
    return m?.manifest && m.status === 'ok'
      ? (m as InstalledModule & { manifest: ModuleManifest })
      : null;
  }

  /** Pastas de pacotes de conteúdo trazidas por módulos utilizáveis. */
  packDirs(): { dir: string; moduleId: string }[] {
    return this.list()
      .filter((m) => m.status === 'ok' && m.manifest)
      .flatMap((m) => m.manifest!.packs.map((p) => ({ dir: join(m.dir, p), moduleId: m.id })));
  }
}

export function toModuleInfo(mod: InstalledModule, locale = 'pt-BR'): ModuleInfoDto {
  const m = mod.manifest;
  return {
    id: mod.id,
    status: mod.status,
    errors: mod.errors,
    name: m ? localize(m.name, locale) : mod.id,
    description: m?.description ? localize(m.description, locale) : null,
    version: m?.version ?? null,
    apiVersion: m?.apiVersion ?? null,
    license: m?.license ?? null,
    authors: m?.authors ?? [],
    kinds: m?.kinds ?? [],
    dependencies: m?.dependencies ?? [],
    capabilities: (m?.capabilities ?? []).map((c) => ({
      id: c.id,
      reason: localize(c.reason, locale),
      ...(c.hosts ? { hosts: c.hosts } : {}),
    })),
    settings: (m?.settings ?? []).map((s) => ({
      key: s.key,
      type: s.type,
      label: localize(s.label, locale),
      hint: s.hint ? localize(s.hint, locale) : null,
      ...(s.default !== undefined ? { default: s.default } : {}),
    })),
    panels: (m?.panels ?? []).map((p) => ({
      id: p.id,
      label: localize(p.label, locale),
      icon: p.icon,
      entry: p.entry,
      gmOnly: p.gmOnly,
    })),
    hasServer: !!m?.server,
    packs: m?.packs ?? [],
  };
}
