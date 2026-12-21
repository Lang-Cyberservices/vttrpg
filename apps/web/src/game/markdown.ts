/**
 * Markdown do diário e dos compêndios. Nada de HTML cru: blocos HTML viram
 * texto, links só http(s)/mailto/`vtt:` e imagens só da própria API; o
 * resultado ainda passa pelo DOMPurify.
 */
import DOMPurify from 'dompurify';
import { Marked } from 'marked';
import type { LinkTarget } from '@vttrpg/shared';

const VTT = /^vtt:(actor|scene|token|doc)\/(\d{1,15})$/;
const IMAGE = /^\/api\/(assets\/\d+|packs\/[a-z0-9-]+\/images\/[a-z0-9_.-]+)$/;

const esc = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** Diz se o leitor pode abrir o alvo de um link `vtt:`; senão vira texto. */
export type LinkCheck = (type: LinkTarget, id: number) => boolean;

export function renderMarkdown(src: string, canOpen: LinkCheck = () => true): string {
  const md = new Marked({
    gfm: true,
    breaks: true,
    async: false,
    renderer: {
      html({ text }) {
        return esc(text);
      },
      link({ href, title, tokens }) {
        const inner = this.parser.parseInline(tokens);
        const vtt = VTT.exec(href);
        if (vtt) {
          const type = vtt[1] as LinkTarget;
          const id = Number(vtt[2]);
          if (!canOpen(type, id)) return `<span class="vtt-missing">${inner}</span>`;
          return `<a href="#" class="vtt-link" data-vtt-type="${type}" data-vtt-id="${id}">${inner}</a>`;
        }
        if (!/^(https?:\/\/|mailto:)/i.test(href)) return inner;
        const t = title ? ` title="${esc(title)}"` : '';
        return `<a href="${esc(href)}"${t} target="_blank" rel="noopener noreferrer">${inner}</a>`;
      },
      image({ href, text }) {
        if (!IMAGE.test(href)) return esc(text);
        return `<img src="${esc(href)}" alt="${esc(text)}" loading="lazy">`;
      },
    },
  });
  const html = md.parse(src) as string;
  return DOMPurify.sanitize(html, {
    ADD_ATTR: ['target'],
    FORBID_TAGS: ['style', 'form', 'input', 'button', 'textarea', 'select', 'iframe'],
  });
}
