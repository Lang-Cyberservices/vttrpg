import { useI18n } from 'vue-i18n';
import { localize, type Localized } from '@vttrpg/shared';

/** Texto de sistemas (string ou por idioma) no idioma da interface. */
export function useLocalized(): (text: Localized | null | undefined) => string {
  const { locale } = useI18n();
  return (text) => localize(text, locale.value);
}
