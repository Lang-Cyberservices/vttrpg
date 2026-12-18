import { z } from 'zod';

/**
 * Texto de sistemas e módulos: uma string só, ou uma por idioma
 * (`{ "pt-BR": "Força", "en": "Strength" }`).
 */
export const LocalizedSchema = z.union([
  z.string().trim().min(1).max(200),
  z
    .record(z.string().regex(/^[a-z]{2}(-[A-Z]{2})?$/), z.string().trim().min(1).max(200))
    .refine((r) => Object.keys(r).length > 0, { message: 'Informe ao menos um idioma' }),
]);
export type Localized = z.infer<typeof LocalizedSchema>;

/** Escolhe o texto do idioma pedido, caindo para o idioma base, pt-BR, en e o primeiro. */
export function localize(text: Localized | null | undefined, locale = 'pt-BR'): string {
  if (text === null || text === undefined) return '';
  if (typeof text === 'string') return text;
  const base = locale.split('-')[0]!;
  const baseMatch = Object.keys(text).find((k) => k.split('-')[0] === base);
  return (
    text[locale] ??
    (baseMatch ? text[baseMatch] : undefined) ??
    text['pt-BR'] ??
    text.en ??
    Object.values(text)[0] ??
    ''
  );
}
