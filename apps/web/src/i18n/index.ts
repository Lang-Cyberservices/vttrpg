import { createI18n } from 'vue-i18n';
import en from './locales/en.js';
import ptBR from './locales/pt-BR.js';

export const SUPPORTED_LOCALES = ['pt-BR', 'en'] as const;
export type SupportedLocale = (typeof SUPPORTED_LOCALES)[number];

const STORAGE_KEY = 'vttrpg.locale';

function initialLocale(): SupportedLocale {
  const saved = localStorage.getItem(STORAGE_KEY);
  if (saved && (SUPPORTED_LOCALES as readonly string[]).includes(saved)) {
    return saved as SupportedLocale;
  }
  return navigator.language.toLowerCase().startsWith('pt') ? 'pt-BR' : 'en';
}

export const i18n = createI18n({
  legacy: false,
  locale: initialLocale(),
  fallbackLocale: 'en',
  messages: { 'pt-BR': ptBR, en },
  datetimeFormats: {
    'pt-BR': {
      short: { dateStyle: 'short', timeStyle: 'short' },
      time: { hour: '2-digit', minute: '2-digit' },
    },
    en: {
      short: { dateStyle: 'short', timeStyle: 'short' },
      time: { hour: '2-digit', minute: '2-digit' },
    },
  },
});

export function setLocale(locale: SupportedLocale): void {
  i18n.global.locale.value = locale;
  localStorage.setItem(STORAGE_KEY, locale);
  document.documentElement.lang = locale;
}
