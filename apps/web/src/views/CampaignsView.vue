<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { useRouter } from 'vue-router';
import type { CampaignDetailDto, CampaignSummaryDto } from '@vttrpg/shared';
import { errorMessage, http } from '../api/http.js';

const { t } = useI18n();
const router = useRouter();
const campaigns = ref<CampaignSummaryDto[] | null>(null);
const name = ref('');
const description = ref('');
const code = ref('');
const error = ref('');

onMounted(async () => {
  try {
    campaigns.value = (await http.get<{ campaigns: CampaignSummaryDto[] }>('/campaigns')).campaigns;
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
    });
    await router.push({ name: 'campaign', params: { id: campaign.id } });
  } catch (err) {
    error.value = errorMessage(err);
  }
}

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
            {{ t(`roles.${c.myRole}`) }} · {{ t(`status.${c.status}`) }}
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
  </div>
</template>
