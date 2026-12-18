<script setup lang="ts">
import { ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { useRoute, useRouter } from 'vue-router';
import { errorMessage } from '../api/http.js';
import { useAuthStore } from '../stores/auth.js';

const { t, locale } = useI18n();
const auth = useAuthStore();
const route = useRoute();
const router = useRouter();
const email = ref('');
const displayName = ref('');
const password = ref('');
const error = ref('');
const busy = ref(false);

async function submit(): Promise<void> {
  busy.value = true;
  error.value = '';
  try {
    await auth.register({
      email: email.value,
      displayName: displayName.value,
      password: password.value,
      locale: locale.value === 'en' ? 'en' : 'pt-BR',
    });
    await router.push(typeof route.query.next === 'string' ? route.query.next : '/');
  } catch (err) {
    error.value = errorMessage(err);
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <section class="card narrow">
    <h1>{{ t('auth.registerTitle') }}</h1>
    <form class="stack" @submit.prevent="submit">
      <label>
        {{ t('auth.displayName') }}
        <input
          v-model="displayName"
          autocomplete="nickname"
          minlength="2"
          maxlength="100"
          required
        />
      </label>
      <label>
        {{ t('auth.email') }}
        <input v-model="email" type="email" autocomplete="email" required />
      </label>
      <label>
        {{ t('auth.password') }}
        <input
          v-model="password"
          type="password"
          autocomplete="new-password"
          minlength="8"
          required
        />
        <small class="muted">{{ t('auth.passwordHint') }}</small>
      </label>
      <p v-if="error" class="status error" role="alert">{{ error }}</p>
      <button type="submit" :disabled="busy">{{ t('auth.register') }}</button>
    </form>
    <p class="muted">
      {{ t('auth.hasAccount') }}
      <RouterLink :to="{ name: 'login', query: route.query }">{{ t('auth.login') }}</RouterLink>
    </p>
  </section>
</template>
