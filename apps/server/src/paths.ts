import { fileURLToPath } from 'node:url';

// Este arquivo fica direto em src/ (e o bundle direto em dist/): os caminhos
// relativos à raiz do repositório valem nos dois casos.

/** Sistemas embutidos (um subdiretório com system.json por sistema). */
export const BUNDLED_SYSTEMS_DIR = fileURLToPath(new URL('../../../systems', import.meta.url));
/** Pacotes de conteúdo embutidos (um subdiretório com pack.json por pacote). */
export const BUNDLED_PACKS_DIR = fileURLToPath(new URL('../../../packs', import.meta.url));
/** Módulos embutidos (um subdiretório com module.json por módulo). */
export const BUNDLED_MODULES_DIR = fileURLToPath(new URL('../../../modules', import.meta.url));
/** Cache local dos pacotes instalados pela administração. */
export const DEFAULT_PACKAGES_CACHE = fileURLToPath(new URL('../.cache/packages', import.meta.url));
