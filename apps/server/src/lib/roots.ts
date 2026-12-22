import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

export interface FoundFolder {
  folder: string;
  dir: string;
  raw: string;
}

/**
 * Pastas `<id>/` com o manifesto pedido em várias raízes. Uma raiz posterior
 * substitui uma pasta de mesmo nome (pacote instalado sobre o embutido).
 */
export async function scanRoots(
  roots: string | readonly string[],
  manifest: string,
): Promise<FoundFolder[]> {
  const found = new Map<string, FoundFolder>();
  for (const root of typeof roots === 'string' ? [roots] : roots) {
    let folders: string[];
    try {
      folders = (await readdir(root, { withFileTypes: true }))
        .filter((e) => e.isDirectory())
        .map((e) => e.name);
    } catch {
      continue; // raiz ausente
    }
    for (const folder of folders) {
      const dir = join(root, folder);
      let raw: string;
      try {
        raw = await readFile(join(dir, manifest), 'utf8');
      } catch {
        continue; // pasta sem manifesto (ex.: README)
      }
      found.set(folder, { folder, dir, raw });
    }
  }
  return [...found.values()].sort((a, b) => a.folder.localeCompare(b.folder));
}
