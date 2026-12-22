<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import {
  API_SCOPES,
  type ApiScope,
  type ApiTokenDto,
  type CampaignSummaryDto,
  type CreatedApiTokenDto,
} from '@vttrpg/shared';
import { errorMessage, http } from '../api/http.js';
import { useAuthStore } from '../stores/auth.js';

const { t, d } = useI18n();
const auth = useAuthStore();
const tokens = ref<ApiTokenDto[]>([]);
const campaigns = ref<CampaignSummaryDto[]>([]);
const error = ref('');
const created = ref<CreatedApiTokenDto | null>(null);
const copied = ref(false);

const name = ref('');
const scopes = ref<ApiScope[]>(['read']);
const campaignId = ref<number | null>(null);
const expiresInDays = ref<number | null>(90);

const active = computed(() => tokens.value.filter((x) => !x.revokedAt));
const revoked = computed(() => tokens.value.filter((x) => x.revokedAt));
const campaignName = (id: number | null) =>
  id === null
    ? t('account.allCampaigns')
    : (campaigns.value.find((c) => c.id === id)?.name ?? `#${id}`);
const apiBase = `${window.location.origin}/api/v1`;

async function load(): Promise<void> {
  try {
    const [list, camps] = await Promise.all([
      http.get<ApiTokenDto[]>('/me/tokens'),
      http.get<{ campaigns: CampaignSummaryDto[] }>('/campaigns'),
    ]);
    tokens.value = list;
    campaigns.value = camps.campaigns;
  } catch (err) {
    error.value = errorMessage(err);
  }
}
onMounted(load);

async function create(): Promise<void> {
  error.value = '';
  copied.value = false;
  try {
    created.value = await http.post<CreatedApiTokenDto>('/me/tokens', {
      name: name.value,
      scopes: scopes.value,
      campaignId: campaignId.value,
      expiresInDays: expiresInDays.value,
    });
    name.value = '';
    await load();
  } catch (err) {
    error.value = errorMessage(err);
  }
}

async function revoke(x: ApiTokenDto): Promise<void> {
  if (!confirm(t('account.confirmRevoke', { name: x.name }))) return;
  try {
    await http.del(`/me/tokens/${x.id}`);
    if (created.value?.token.id === x.id) created.value = null;
    await load();
  } catch (err) {
    error.value = errorMessage(err);
  }
}

async function copy(): Promise<void> {
  if (!created.value) return;
  await navigator.clipboard.writeText(created.value.secret);
  copied.value = true;
}
</script>

<template>
  <div class="stack account">
    <h1>{{ t('account.title') }}</h1>
    <p class="muted">{{ auth.user?.displayName }}</p>
    <p v-if="error" class="status error" role="alert">{{ error }}</p>

    <section class="card stack">
      <h2>{{ t('account.tokens') }}</h2>
      <p class="muted small">{{ t('account.tokensHint') }}</p>
      <p class="muted small mono">{{ apiBase }}</p>

      <div v-if="created" class="card-lite stack secret" role="status">
        <p class="small strong">{{ t('account.secretOnce') }}</p>
        <div class="row">
          <code class="grow mono">{{ created.secret }}</code>
          <button type="button" class="secondary small" @click="copy">
            {{ copied ? t('account.copied') : t('account.copy') }}
          </button>
        </div>
      </div>

      <form class="stack" @submit.prevent="create">
        <div class="row wrap">
          <label class="grow">
            {{ t('account.name') }}
            <input
              v-model="name"
              required
              maxlength="60"
              :placeholder="t('account.namePlaceholder')"
            />
          </label>
          <label>
            {{ t('account.campaign') }}
            <select v-model="campaignId">
              <option :value="null">{{ t('account.allCampaigns') }}</option>
              <option v-for="c in campaigns" :key="c.id" :value="c.id">{{ c.name }}</option>
            </select>
          </label>
          <label>
            {{ t('account.expires') }}
            <select v-model="expiresInDays">
              <option :value="30">{{ t('account.days', { n: 30 }) }}</option>
              <option :value="90">{{ t('account.days', { n: 90 }) }}</option>
              <option :value="365">{{ t('account.days', { n: 365 }) }}</option>
              <option :value="null">{{ t('account.never') }}</option>
            </select>
          </label>
        </div>
        <fieldset class="row scopes">
          <legend class="small">{{ t('account.scopes') }}</legend>
          <label v-for="s in API_SCOPES" :key="s" class="inline-check small">
            <input v-model="scopes" type="checkbox" :value="s" />
            <span>
              <strong>{{ s }}</strong> — {{ t(`account.scope.${s}`) }}
            </span>
          </label>
        </fieldset>
        <div>
          <button type="submit" :disabled="!scopes.length">{{ t('account.create') }}</button>
        </div>
      </form>

      <p v-if="!tokens.length" class="muted small">{{ t('account.noTokens') }}</p>
      <ul v-if="active.length" class="list">
        <li v-for="x in active" :key="x.id" class="row wrap">
          <span class="grow">
            <strong>{{ x.name }}</strong>
            <span class="muted small mono"> vtt_{{ x.prefix }}_…</span>
            <br />
            <span class="muted small">
              {{ x.scopes.join(', ') }} · {{ campaignName(x.campaignId) }} ·
              {{
                x.expiresAt
                  ? t('account.expiresAt', { date: d(new Date(x.expiresAt), 'short') })
                  : t('account.never')
              }}
              ·
              {{
                x.lastUsedAt
                  ? t('account.lastUsed', { date: d(new Date(x.lastUsedAt), 'short') })
                  : t('account.unused')
              }}
            </span>
          </span>
          <button type="button" class="danger small" @click="revoke(x)">
            {{ t('account.revoke') }}
          </button>
        </li>
      </ul>
      <details v-if="revoked.length">
        <summary class="small muted">{{ t('account.revokedList', { n: revoked.length }) }}</summary>
        <ul class="list">
          <li v-for="x in revoked" :key="x.id" class="small muted">
            {{ x.name }} · vtt_{{ x.prefix }}_… · {{ d(new Date(x.revokedAt!), 'short') }}
          </li>
        </ul>
      </details>
    </section>
  </div>
</template>

<style scoped>
.account {
  max-width: 760px;
  margin: 0 auto;
}
h1 {
  margin: 0;
}
.secret code {
  overflow-wrap: anywhere;
  padding: 0.3rem 0.5rem;
  background: var(--bg);
  border-radius: 6px;
}
.scopes {
  border: none;
  padding: 0;
  margin: 0;
  flex-wrap: wrap;
  gap: 0.75rem;
}
</style>
