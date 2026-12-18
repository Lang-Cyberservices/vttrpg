<script setup lang="ts">
import { useI18n } from 'vue-i18n';
import { setLocale, SUPPORTED_LOCALES, type SupportedLocale } from './i18n/index.js';

const { t, locale } = useI18n();

function onLocaleChange(event: Event): void {
  setLocale((event.target as HTMLSelectElement).value as SupportedLocale);
}
</script>

<template>
  <header class="topbar">
    <RouterLink to="/" class="brand">{{ t('app.title') }}</RouterLink>
    <label class="locale">
      <span>{{ t('nav.language') }}</span>
      <select :value="locale" @change="onLocaleChange">
        <option v-for="l in SUPPORTED_LOCALES" :key="l" :value="l">{{ l }}</option>
      </select>
    </label>
  </header>
  <main class="content">
    <RouterView />
  </main>
</template>
