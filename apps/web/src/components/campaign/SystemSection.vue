<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import {
  isSafeUpgrade,
  type CampaignSummaryDto,
  type SwitchReportDto,
  type SystemSummaryDto,
} from '@vttrpg/shared';
import { ApiError, errorMessage, http } from '../../api/http.js';
import { useLocalized } from '../../composables/localized.js';

/**
 * Sistema da campanha (RN-011/RN-025): o que está em uso, a licença, a troca
 * em duas etapas (conferir e aplicar) e a confirmação de atualizações
 * incompatíveis.
 */
const props = defineProps<{ campaign: CampaignSummaryDto }>();
const emit = defineEmits<{ changed: [] }>();
const { t } = useI18n();
const L = useLocalized();

const systems = ref<SystemSummaryDto[]>([]);
const error = ref('');
const busy = ref(false);
const isGm = computed(() => props.campaign.myRole === 'gm');

onMounted(async () => {
  try {
    systems.value = (await http.get<{ systems: SystemSummaryDto[] }>('/systems')).systems;
  } catch (err) {
    error.value = errorMessage(err);
  }
});

const current = computed(() => systems.value.find((s) => s.id === props.campaign.systemId));
const upgrade = computed(() => {
  const from = props.campaign.systemVersion;
  const to = current.value?.version;
  return from && to && current.value?.status === 'ok' && !isSafeUpgrade(from, to)
    ? { from, to }
    : null;
});
const others = computed(() =>
  systems.value.filter((s) => s.status === 'ok' && s.id !== props.campaign.systemId),
);

// ---------- Troca ----------
const targetId = ref('');
const typeMap = ref<Record<string, string>>({});
const report = ref<SwitchReportDto | null>(null);
const target = computed(() => systems.value.find((s) => s.id === targetId.value));
watch(targetId, () => {
  report.value = null;
  typeMap.value = {};
});

async function call(fn: () => Promise<void>): Promise<void> {
  error.value = '';
  busy.value = true;
  try {
    await fn();
  } catch (err) {
    error.value = errorMessage(err);
    const details = err instanceof ApiError ? (err.details as { report?: SwitchReportDto }) : null;
    if (details?.report) report.value = details.report;
  } finally {
    busy.value = false;
  }
}

const check = () =>
  call(async () => {
    report.value = (
      await http.post<{ report: SwitchReportDto }>(`/campaigns/${props.campaign.id}/system/check`, {
        systemId: targetId.value,
        typeMap: typeMap.value,
      })
    ).report;
  });

const apply = (systemId: string) =>
  call(async () => {
    const question = systemId === props.campaign.systemId ? 'confirmUpgrade' : 'confirmSwitch';
    if (!confirm(t(`game.system.${question}`))) return;
    await http.post(`/campaigns/${props.campaign.id}/system`, {
      systemId,
      typeMap: typeMap.value,
    });
    targetId.value = '';
    emit('changed');
  });
</script>

<template>
  <section class="card">
    <h2>{{ t('game.system.title') }}</h2>
    <p v-if="error" class="status error small" role="alert">{{ error }}</p>

    <template v-if="current">
      <p>
        <strong>{{ L(current.name) }}</strong>
        <span class="muted">
          · {{ t('game.system.version', { v: current.version ?? '?' }) }}
          <template v-if="current.license"> · {{ current.license }}</template>
        </span>
      </p>
      <p v-if="current.description" class="muted small">{{ L(current.description) }}</p>
      <p v-if="current.status !== 'ok'" class="status error small">
        {{ t('game.system.unavailable') }} {{ current.errors.join('; ') }}
      </p>
      <details v-if="current.attribution" class="small">
        <summary>{{ t('game.system.attribution') }}</summary>
        <p class="muted">{{ current.attribution }}</p>
      </details>
    </template>
    <p v-else-if="systems.length" class="status error small">
      {{ t('game.system.missing', { id: campaign.systemId }) }}
    </p>

    <div v-if="upgrade" class="status warn small">
      <p>{{ t('game.system.upgradeRequired', upgrade) }}</p>
      <button v-if="isGm" type="button" :disabled="busy" @click="apply(campaign.systemId)">
        {{ t('game.system.applyUpgrade') }}
      </button>
    </div>

    <form v-if="isGm && others.length" class="stack" @submit.prevent="check">
      <label>
        {{ t('game.system.switchTo') }}
        <select v-model="targetId">
          <option value="">—</option>
          <option v-for="s in others" :key="s.id" :value="s.id">
            {{ L(s.name) }} ({{ s.version }})
          </option>
        </select>
      </label>

      <template v-if="report && target">
        <p class="small">
          {{ t('game.system.actorsByType') }}
          <span v-if="Object.keys(report.typeCounts).length === 0" class="muted">—</span>
          <span v-for="(n, type) in report.typeCounts" :key="type" class="pill">
            {{ type }}: {{ n }}
          </span>
        </p>
        <label v-for="type in report.missingTypes" :key="type">
          {{ t('game.system.mapType', { type }) }}
          <select v-model="typeMap[type]">
            <option :value="undefined">—</option>
            <option v-for="x in target.actorTypes" :key="x.id" :value="x.id">
              {{ L(x.label) }}
            </option>
          </select>
        </label>
        <p v-if="report.unknownFields.length" class="muted small">
          {{ t('game.system.unknownFields', { n: report.unknownFields.length }) }}
        </p>
        <ul v-if="report.errors.length" class="small errors">
          <li v-for="e in report.errors" :key="e">{{ e }}</li>
        </ul>
      </template>

      <div class="row">
        <button type="submit" class="secondary" :disabled="!targetId || busy">
          {{ t('game.system.check') }}
        </button>
        <button
          type="button"
          :disabled="!report?.ok || busy || report.systemId !== targetId"
          @click="apply(targetId)"
        >
          {{ t('game.system.switch') }}
        </button>
      </div>
    </form>
  </section>
</template>

<style scoped>
.pill {
  display: inline-block;
  margin: 0 0.25rem;
  padding: 0 0.45rem;
  border: 1px solid var(--border);
  border-radius: 999px;
}
.errors {
  color: #dc2626;
  margin: 0;
  padding-left: 1.1rem;
}
.warn {
  display: grid;
  gap: 0.4rem;
  padding: 0.5rem 0.7rem;
  border-radius: 8px;
  background: color-mix(in srgb, #d97706 15%, transparent);
}
.warn p {
  margin: 0;
}
</style>
