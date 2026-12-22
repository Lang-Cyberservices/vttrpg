<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { useRoute, useRouter } from 'vue-router';
import { setLocale, SUPPORTED_LOCALES, type SupportedLocale } from './i18n/index.js';
import { useAuthStore } from './stores/auth.js';

const { t, locale } = useI18n();
const auth = useAuthStore();
const route = useRoute();
const router = useRouter();
const fullscreen = computed(() => route.meta.fullscreen === true);

function onLocaleChange(event: Event): void {
  setLocale((event.target as HTMLSelectElement).value as SupportedLocale);
}

async function logout(): Promise<void> {
  await auth.logout();
  await router.push({ name: 'login' });
}
</script>

<template>
  <header v-if="!fullscreen" class="topbar">
    <RouterLink to="/" class="brand">{{ t('app.title') }}</RouterLink>
    <nav class="topnav">
      <template v-if="auth.user">
        <RouterLink to="/">{{ t('nav.campaigns') }}</RouterLink>
        <RouterLink v-if="auth.user.isAdmin" to="/admin">{{ t('nav.admin') }}</RouterLink>
        <RouterLink to="/account">{{ auth.user.displayName }}</RouterLink>
        <button type="button" class="link" @click="logout">{{ t('nav.logout') }}</button>
      </template>
      <label class="locale">
        <span class="sr-only">{{ t('nav.language') }}</span>
        <select :value="locale" :aria-label="t('nav.language')" @change="onLocaleChange">
          <option v-for="l in SUPPORTED_LOCALES" :key="l" :value="l">{{ l }}</option>
        </select>
      </label>
    </nav>
  </header>
  <main :class="fullscreen ? 'fullscreen' : 'content'">
    <RouterView />
  </main>
</template>
