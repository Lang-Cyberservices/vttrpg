<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { useRouter } from 'vue-router';
import {
  CAMPAIGN_ROLES,
  CAMPAIGN_STATUSES,
  type CampaignDetailDto,
  type CampaignRole,
  type CampaignStatus,
  type InviteDto,
  type MemberDto,
} from '@vttrpg/shared';
import { ApiError, errorMessage, http } from '../api/http.js';
import SystemSection from '../components/campaign/SystemSection.vue';
import { useAuthStore } from '../stores/auth.js';

const props = defineProps<{ id: number }>();
const { t, d } = useI18n();
const router = useRouter();
const auth = useAuthStore();

const campaign = ref<CampaignDetailDto | null>(null);
const invites = ref<InviteDto[]>([]);
const error = ref('');
const copiedId = ref<number | null>(null);

const isGm = computed(() => campaign.value?.myRole === 'gm');
const exportChat = ref(false);
const exportUrl = computed(
  () => `/api/campaigns/${props.id}/export${exportChat.value ? '?chat=1' : ''}`,
);
const form = ref({ name: '', description: '', status: 'active' as CampaignStatus });
const newInvite = ref({
  role: 'player' as 'player' | 'observer',
  maxUses: null as number | null,
  expiresInHours: 168 as number | null,
});

async function load(): Promise<void> {
  try {
    campaign.value = (
      await http.get<{ campaign: CampaignDetailDto }>(`/campaigns/${props.id}`)
    ).campaign;
    form.value = {
      name: campaign.value.name,
      description: campaign.value.description ?? '',
      status: campaign.value.status,
    };
    if (isGm.value) {
      invites.value = (
        await http.get<{ invites: InviteDto[] }>(`/campaigns/${props.id}/invites`)
      ).invites;
    }
  } catch (err) {
    error.value = errorMessage(err);
  }
}
onMounted(load);

async function save(): Promise<void> {
  if (!campaign.value) return;
  error.value = '';
  try {
    campaign.value = (
      await http.patch<{ campaign: CampaignDetailDto }>(`/campaigns/${props.id}`, {
        version: campaign.value.version,
        name: form.value.name,
        description: form.value.description || null,
        status: form.value.status,
      })
    ).campaign;
  } catch (err) {
    error.value = errorMessage(err);
    if (err instanceof ApiError && err.status === 409) await load();
  }
}

async function setRole(member: MemberDto, role: CampaignRole): Promise<void> {
  try {
    const res = await http.patch<{ members: MemberDto[] }>(
      `/campaigns/${props.id}/members/${member.userId}`,
      { role },
    );
    if (campaign.value) campaign.value.members = res.members;
  } catch (err) {
    error.value = errorMessage(err);
  }
}

async function removeMember(member: MemberDto): Promise<void> {
  const self = member.userId === auth.user?.id;
  if (!self && !confirm(t('common.confirmDelete'))) return;
  try {
    const res = await http.del<{ members: MemberDto[] }>(
      `/campaigns/${props.id}/members/${member.userId}`,
    );
    if (self) return void router.push('/');
    if (campaign.value) campaign.value.members = res.members;
  } catch (err) {
    error.value = errorMessage(err);
  }
}

async function createInvite(): Promise<void> {
  try {
    const { invite } = await http.post<{ invite: InviteDto }>(
      `/campaigns/${props.id}/invites`,
      newInvite.value,
    );
    invites.value.unshift(invite);
  } catch (err) {
    error.value = errorMessage(err);
  }
}

async function revoke(invite: InviteDto): Promise<void> {
  await http.del(`/campaigns/${props.id}/invites/${invite.id}`);
  invite.revokedAt = new Date().toISOString();
}

const inviteLink = (code: string) => `${location.origin}/join/${code}`;

async function copy(invite: InviteDto): Promise<void> {
  await navigator.clipboard.writeText(inviteLink(invite.code));
  copiedId.value = invite.id;
  setTimeout(() => (copiedId.value = null), 1500);
}
</script>

<template>
  <p v-if="error" class="status error" role="alert">{{ error }}</p>
  <p v-if="!campaign && !error" class="muted">{{ t('common.loading') }}</p>
  <template v-if="campaign">
    <div class="row">
      <div class="grow">
        <h1>{{ campaign.name }}</h1>
        <p class="muted">
          {{ t(`roles.${campaign.myRole}`) }} · {{ t(`status.${campaign.status}`) }}
        </p>
      </div>
      <RouterLink :to="{ name: 'play', params: { id: campaign.id } }" class="button">
        {{ t('campaigns.play') }}
      </RouterLink>
    </div>
    <p v-if="campaign.description" class="pre">{{ campaign.description }}</p>

    <section class="card">
      <h2>{{ t('campaigns.members') }}</h2>
      <ul class="list">
        <li v-for="m in campaign.members" :key="m.userId" class="row">
          <span class="grow">
            {{ m.displayName }}
            <span v-if="m.userId === campaign.ownerId" class="muted small"
              >({{ t('campaigns.owner') }})</span
            >
          </span>
          <select
            v-if="isGm && m.userId !== campaign.ownerId"
            :value="m.role"
            :aria-label="m.displayName"
            @change="setRole(m, ($event.target as HTMLSelectElement).value as CampaignRole)"
          >
            <option v-for="r in CAMPAIGN_ROLES" :key="r" :value="r">{{ t(`roles.${r}`) }}</option>
          </select>
          <span v-else class="muted">{{ t(`roles.${m.role}`) }}</span>
          <button
            v-if="m.userId !== campaign.ownerId && (isGm || m.userId === auth.user?.id)"
            type="button"
            class="danger"
            @click="removeMember(m)"
          >
            {{ m.userId === auth.user?.id ? t('campaigns.leave') : t('campaigns.remove') }}
          </button>
        </li>
      </ul>
    </section>

    <template v-if="isGm">
      <section class="card">
        <h2>{{ t('invites.title') }}</h2>
        <form class="row wrap" @submit.prevent="createInvite">
          <label>
            {{ t('invites.role') }}
            <select v-model="newInvite.role">
              <option value="player">{{ t('roles.player') }}</option>
              <option value="observer">{{ t('roles.observer') }}</option>
            </select>
          </label>
          <label>
            {{ t('invites.maxUses') }}
            <select v-model="newInvite.maxUses">
              <option :value="null">{{ t('invites.unlimited') }}</option>
              <option v-for="n in [1, 5, 10]" :key="n" :value="n">{{ n }}</option>
            </select>
          </label>
          <label>
            {{ t('invites.expiresIn') }}
            <select v-model="newInvite.expiresInHours">
              <option :value="24">{{ t('invites.hours', { n: 24 }) }}</option>
              <option :value="168">{{ t('invites.days', { n: 7 }) }}</option>
              <option :value="720">{{ t('invites.days', { n: 30 }) }}</option>
              <option :value="null">{{ t('invites.never') }}</option>
            </select>
          </label>
          <button type="submit">{{ t('invites.create') }}</button>
        </form>
        <p v-if="invites.length === 0" class="muted">{{ t('invites.empty') }}</p>
        <ul class="list">
          <li v-for="i in invites" :key="i.id" class="row wrap" :class="{ faded: i.revokedAt }">
            <code class="mono strong">{{ i.code }}</code>
            <span class="muted small grow">
              {{ t(`roles.${i.role}`) }} ·
              {{
                i.maxUses === null
                  ? t('invites.usesUnlimited', { uses: i.uses })
                  : t('invites.uses', { uses: i.uses, max: i.maxUses })
              }}
              <template v-if="i.expiresAt">
                · {{ t('invites.expires', { date: d(new Date(i.expiresAt), 'short') }) }}</template
              >
              <template v-if="i.revokedAt"> · {{ t('invites.revoked') }}</template>
            </span>
            <template v-if="!i.revokedAt">
              <button type="button" class="secondary" @click="copy(i)">
                {{
                  copiedId === i.id
                    ? t('common.copied')
                    : `${t('common.copy')} ${t('invites.link')}`
                }}
              </button>
              <button type="button" class="danger" @click="revoke(i)">
                {{ t('invites.revoke') }}
              </button>
            </template>
          </li>
        </ul>
      </section>

      <section class="card">
        <h2>{{ t('campaigns.settings') }}</h2>
        <form class="stack" @submit.prevent="save">
          <label>
            {{ t('campaigns.name') }}
            <input v-model="form.name" maxlength="120" required />
          </label>
          <label>
            {{ t('campaigns.description') }}
            <textarea v-model="form.description" rows="3" maxlength="5000" />
          </label>
          <label>
            {{ t('campaigns.statusLabel') }}
            <select v-model="form.status">
              <option v-for="s in CAMPAIGN_STATUSES" :key="s" :value="s">
                {{ t(`status.${s}`) }}
              </option>
            </select>
          </label>
          <button type="submit">{{ t('common.save') }}</button>
        </form>
      </section>

      <section class="card">
        <h2>{{ t('campaigns.export') }}</h2>
        <p class="muted small">{{ t('campaigns.exportHint') }}</p>
        <div class="row">
          <label class="grow inline-check">
            <input v-model="exportChat" type="checkbox" />
            {{ t('campaigns.exportChat') }}
          </label>
          <a :href="exportUrl" class="button" download>{{ t('campaigns.export') }}</a>
        </div>
      </section>
    </template>
    <SystemSection
      v-if="campaign"
      :key="`${campaign.systemId}-${campaign.version}`"
      :campaign="campaign"
      @changed="load"
    />
  </template>
</template>
