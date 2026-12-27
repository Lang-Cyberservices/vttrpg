<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { useRouter } from 'vue-router';
import type {
  CampaignDetailDto,
  CampaignSummaryDto,
  ImportReportDto,
  SystemSummaryDto,
} from '@vttrpg/shared';
import { errorMessage, http } from '../api/http.js';
import { useLocalized } from '../composables/localized.js';

const { t } = useI18n();
const router = useRouter();
const campaigns = ref<CampaignSummaryDto[] | null>(null);
const name = ref('');
const description = ref('');
const code = ref('');
const error = ref('');
const L = useLocalized();
const systems = ref<SystemSummaryDto[]>([]);
const systemId = ref('simple');
/** Começa com a mesa (modo teatro) já ativa. */
const theater = ref(true);
const usable = computed(() => systems.value.filter((s) => s.status === 'ok'));
const chosen = computed(() => systems.value.find((s) => s.id === systemId.value));
const systemName = (id: string) => {
  const s = systems.value.find((x) => x.id === id);
  return s ? L(s.name) : id;
};

onMounted(async () => {
  try {
    const [list, installed] = await Promise.all([
      http.get<{ campaigns: CampaignSummaryDto[] }>('/campaigns'),
      http.get<{ systems: SystemSummaryDto[] }>('/systems'),
    ]);
    campaigns.value = list.campaigns;
    systems.value = installed.systems;
  } catch (err) {
    error.value = errorMessage(err);
  }
});

async function create(): Promise<void> {
  error.value = '';
  try {
    const { campaign } = await http.post<{ campaign: CampaignDetailDto }>('/campaigns', {
      name: name.value,
      description: description.value || undefined,
      systemId: systemId.value,
      theater: theater.value,
    });
    await router.push({ name: 'campaign', params: { id: campaign.id } });
  } catch (err) {
    error.value = errorMessage(err);
  }
}

// ---------- Importar campanha (RN-121/RN-122) ----------

const importFile = ref<File | null>(null);
const report = ref<ImportReportDto | null>(null);
const importName = ref('');
const importing = ref(false);
const importError = ref('');

function pickImport(ev: Event): void {
  importFile.value = (ev.target as HTMLInputElement).files?.[0] ?? null;
  report.value = null;
  importError.value = '';
}
function importForm(): FormData {
  const form = new FormData();
  if (importName.value.trim()) form.append('name', importName.value.trim());
  form.append('file', importFile.value!, importFile.value!.name);
  return form;
}
async function checkImport(): Promise<void> {
  if (!importFile.value) return;
  importing.value = true;
  importError.value = '';
  try {
    report.value = (
      await http.post<{ report: ImportReportDto }>('/campaigns/import/check', importForm())
    ).report;
    importName.value = report.value.name ?? '';
  } catch (err) {
    importError.value = errorMessage(err);
  } finally {
    importing.value = false;
  }
}
async function doImport(): Promise<void> {
  if (!importFile.value || !report.value?.ok) return;
  importing.value = true;
  importError.value = '';
  try {
    const { campaignId } = await http.post<{ campaignId: number }>(
      '/campaigns/import',
      importForm(),
    );
    await router.push({ name: 'campaign', params: { id: campaignId } });
  } catch (err) {
    importError.value = errorMessage(err);
  } finally {
    importing.value = false;
  }
}
const reportCounts = computed(() =>
  Object.entries(report.value?.counts ?? {})
    .filter(([, n]) => n > 0)
    .map(([k, n]) => `${n} ${t(`campaigns.counts.${k}`)}`)
    .join(' · '),
);

function join(): void {
  const c = code.value.trim();
  if (c) void router.push({ name: 'join', params: { code: c } });
}
</script>

<template>
  <h1>{{ t('campaigns.title') }}</h1>
  <p v-if="error" class="status error" role="alert">{{ error }}</p>

  <section class="card">
    <p v-if="campaigns === null" class="muted">{{ t('common.loading') }}</p>
    <p v-else-if="campaigns.length === 0" class="muted">{{ t('campaigns.empty') }}</p>
    <ul v-else class="list">
      <li v-for="c in campaigns" :key="c.id" class="row">
        <div class="grow">
          <RouterLink :to="{ name: 'campaign', params: { id: c.id } }" class="strong">
            {{ c.name }}
          </RouterLink>
          <div class="muted small">
            {{ t(`roles.${c.myRole}`) }} · {{ t(`status.${c.status}`) }} ·
            {{ systemName(c.systemId) }}
          </div>
        </div>
        <RouterLink :to="{ name: 'play', params: { id: c.id } }" class="button">
          {{ t('campaigns.play') }}
        </RouterLink>
      </li>
    </ul>
  </section>

  <div class="grid-2">
    <section class="card">
      <h2>{{ t('campaigns.newTitle') }}</h2>
      <form class="stack" @submit.prevent="create">
        <label>
          {{ t('campaigns.name') }}
          <input v-model="name" maxlength="120" required />
        </label>
        <label>
          {{ t('campaigns.description') }} <span class="muted">({{ t('common.optional') }})</span>
          <textarea v-model="description" rows="3" maxlength="5000" />
        </label>
        <label>
          {{ t('game.system.title') }}
          <select v-model="systemId">
            <option v-for="s in usable" :key="s.id" :value="s.id">
              {{ L(s.name) }} ({{ s.version }})
            </option>
          </select>
        </label>
        <p v-if="chosen?.description" class="muted small">{{ L(chosen.description) }}</p>
        <label class="check">
          <input v-model="theater" type="checkbox" />
          🎭 {{ t('game.theater.startWithTable') }}
        </label>
        <button type="submit">{{ t('common.create') }}</button>
      </form>
    </section>
    <section class="card">
      <h2>{{ t('campaigns.joinWithCode') }}</h2>
      <form class="row" @submit.prevent="join">
        <input v-model="code" :placeholder="t('campaigns.code')" class="grow mono" maxlength="32" />
        <button type="submit">{{ t('campaigns.join') }}</button>
      </form>
    </section>
    <section class="card">
      <h2>{{ t('campaigns.importTitle') }}</h2>
      <p class="muted small">{{ t('campaigns.importHint') }}</p>
      <form class="stack" @submit.prevent="report?.ok ? doImport() : checkImport()">
        <label>
          {{ t('campaigns.importFile') }}
          <input type="file" accept=".zip,application/zip" @change="pickImport" />
        </label>
        <template v-if="report">
          <p class="small">
            <strong>{{ report.name }}</strong>
            <span v-if="report.exportedAt" class="muted">
              ·
              {{
                t('campaigns.importFrom', {
                  date: report.exportedAt.slice(0, 10),
                  system: report.system
                    ? `${report.system.id} ${report.system.version ?? ''}`.trim()
                    : '—',
                })
              }}
            </span>
          </p>
          <p v-if="reportCounts" class="muted small">{{ reportCounts }}</p>
          <div v-if="report.errors.length" class="status error small" role="alert">
            <strong>{{ t('campaigns.importErrors') }}</strong>
            <ul>
              <li v-for="e in report.errors" :key="e">{{ e }}</li>
            </ul>
          </div>
          <div v-if="report.warnings.length" class="small">
            <strong>{{ t('campaigns.importWarnings') }}</strong>
            <ul>
              <li v-for="w in report.warnings" :key="w">{{ w }}</li>
            </ul>
          </div>
          <label v-if="report.ok">
            {{ t('campaigns.importName') }}
            <input v-model="importName" maxlength="120" required />
          </label>
        </template>
        <p v-if="importError" class="status error small" role="alert">{{ importError }}</p>
        <button type="submit" :disabled="!importFile || importing">
          {{
            importing
              ? t('campaigns.importing')
              : report?.ok
                ? t('campaigns.importDo')
                : t('campaigns.importCheck')
          }}
        </button>
      </form>
    </section>
  </div>
</template>

<style scoped>
.check {
  display: flex;
  align-items: center;
  gap: 0.5rem;
}
</style>
