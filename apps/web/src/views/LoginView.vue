<script setup lang="ts">
import { ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { useRoute, useRouter } from 'vue-router';
import { errorMessage } from '../api/http.js';
import { useAuthStore } from '../stores/auth.js';

const { t } = useI18n();
const auth = useAuthStore();
const route = useRoute();
const router = useRouter();
const email = ref('');
const password = ref('');
const error = ref('');
const busy = ref(false);

async function submit(): Promise<void> {
  busy.value = true;
  error.value = '';
  try {
    await auth.login({ email: email.value, password: password.value });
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
    <h1>{{ t('auth.loginTitle') }}</h1>
    <form class="stack" @submit.prevent="submit">
      <label>
        {{ t('auth.email') }}
        <input v-model="email" type="email" autocomplete="email" required />
      </label>
      <label>
        {{ t('auth.password') }}
        <input v-model="password" type="password" autocomplete="current-password" required />
      </label>
      <p v-if="error" class="status error" role="alert">{{ error }}</p>
      <button type="submit" :disabled="busy">{{ t('auth.login') }}</button>
    </form>
    <p class="muted">
      {{ t('auth.noAccount') }}
      <RouterLink :to="{ name: 'register', query: route.query }">{{
        t('auth.register')
      }}</RouterLink>
    </p>
  </section>
</template>
