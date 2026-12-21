import type { LinkTarget } from '@vttrpg/shared';
import { useContentStore } from '../stores/content.js';
import { useTableStore } from '../stores/table.js';

/** Links `vtt:` do diário: quem pode abrir e o que fazer no clique (RN-092). */
export function useVttLinks() {
  const table = useTableStore();
  const content = useContentStore();

  function canOpen(type: LinkTarget, id: number): boolean {
    if (type === 'actor') return table.actorsById.has(id);
    if (type === 'token') return table.tokens.some((x) => x.id === id);
    if (type === 'scene') return table.isGm && table.scenes.some((x) => x.id === id);
    return content.documents.some((x) => x.id === id);
  }

  function open(type: LinkTarget, id: number): void {
    if (!canOpen(type, id)) return;
    if (type === 'actor') table.openSheet({ kind: 'actor', id });
    else if (type === 'doc') content.openDocument(id);
    else if (type === 'scene') void table.loadScene(id);
    else {
      const token = table.tokens.find((x) => x.id === id);
      if (token) {
        table.selectedTokenId = id;
        table.openTokenSheet(token);
      }
    }
  }

  /** Clique delegado num container com HTML do `renderMarkdown`. */
  function onClick(e: MouseEvent): void {
    const a = (e.target as HTMLElement).closest<HTMLElement>('a.vtt-link');
    if (!a) return;
    e.preventDefault();
    open(a.dataset.vttType as LinkTarget, Number(a.dataset.vttId));
  }

  return { canOpen, open, onClick };
}
