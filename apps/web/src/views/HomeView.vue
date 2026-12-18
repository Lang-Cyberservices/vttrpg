<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { roll, type RollResult } from '@vttrpg/dice';
import { useHealthStore } from '../stores/health.js';

const { t } = useI18n();
const health = useHealthStore();
onMounted(() => void health.refresh());

const statusText = computed(() => {
  if (health.loading) return t('health.loading');
  if (health.unreachable || !health.data) return t('health.unreachable');
  return health.data.status === 'ok' ? t('health.ok') : t('health.degraded');
});
const statusClass = computed(() =>
  health.loading ? 'pending' : health.data?.status === 'ok' ? 'ok' : 'error',
);

const expression = ref('4d6kh3 + 2');
const lastRoll = ref<RollResult | null>(null);
const rollError = ref('');

function doRoll(): void {
  try {
    lastRoll.value = roll(expression.value);
    rollError.value = '';
  } catch (err) {
    lastRoll.value = null;
    rollError.value = err instanceof Error ? err.message : String(err);
  }
}
</script>

<template>
  <section class="hero">
    <h1>{{ t('app.title') }}</h1>
    <p>{{ t('app.tagline') }}</p>
  </section>

  <section class="card" data-testid="health">
    <h2>{{ t('health.title') }}</h2>
    <p class="status" :class="statusClass">{{ statusText }}</p>
    <template v-if="health.data">
      <p class="muted">
        {{ t('health.version', { version: health.data.version }) }} ·
        {{ t('health.uptime', { seconds: health.data.uptimeSeconds }) }}
      </p>
      <ul class="checks">
        <li v-for="(check, name) in health.data.checks" :key="name" :class="check.status">
          {{ t('health.check', { name, status: check.status }) }}
          <span v-if="check.latencyMs !== undefined" class="muted">({{ check.latencyMs }} ms)</span>
          <span v-if="check.error" class="muted">— {{ check.error }}</span>
        </li>
      </ul>
    </template>
    <button type="button" :disabled="health.loading" @click="health.refresh()">
      {{ t('health.retry') }}
    </button>
  </section>

  <section class="card">
    <h2>{{ t('dice.title') }}</h2>
    <p class="muted">{{ t('dice.hint') }}</p>
    <form class="dice-form" @submit.prevent="doRoll">
      <input v-model="expression" :placeholder="t('dice.placeholder')" aria-label="dice" />
      <button type="submit">{{ t('dice.roll') }}</button>
    </form>
    <p v-if="rollError" class="status error">{{ rollError }}</p>
    <p v-else-if="lastRoll" class="roll">
      <code>{{ lastRoll.rendered }}</code>
      <strong>{{ t('dice.total') }}: {{ lastRoll.total }}</strong>
    </p>
  </section>
</template>
