<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { useRouter } from 'vue-router';
import type { InvitePreviewDto } from '@vttrpg/shared';
import { errorMessage, http } from '../api/http.js';

const props = defineProps<{ code: string }>();
const { t } = useI18n();
const router = useRouter();
const invite = ref<InvitePreviewDto | null>(null);
const error = ref('');

onMounted(async () => {
  try {
    invite.value = (
      await http.get<{ invite: InvitePreviewDto }>(`/invites/${encodeURIComponent(props.code)}`)
    ).invite;
  } catch (err) {
    error.value = errorMessage(err);
  }
});

async function accept(): Promise<void> {
  try {
    const res = await http.post<{ campaignId: number }>(
      `/invites/${encodeURIComponent(props.code)}/accept`,
    );
    await router.push({ name: 'campaign', params: { id: res.campaignId } });
  } catch (err) {
    error.value = errorMessage(err);
  }
}
</script>

<template>
  <section class="card narrow">
    <h1>{{ t('invites.joinTitle') }}</h1>
    <p v-if="error" class="status error" role="alert">{{ error }}</p>
    <p v-else-if="!invite" class="muted">{{ t('common.loading') }}</p>
    <template v-else>
      <p v-if="invite.alreadyMember">
        {{ t('invites.alreadyMember') }}
        <RouterLink :to="{ name: 'campaign', params: { id: invite.campaignId } }">
          {{ invite.campaignName }}
        </RouterLink>
      </p>
      <p v-else-if="!invite.valid" class="status error">
        {{ t(`invites.invalid.${invite.reason ?? 'expired'}`) }}
      </p>
      <template v-else>
        <p>
          {{ t('invites.joinAs', { name: invite.campaignName, role: t(`roles.${invite.role}`) }) }}
        </p>
        <button type="button" @click="accept">{{ t('invites.accept') }}</button>
      </template>
    </template>
  </section>
</template>
