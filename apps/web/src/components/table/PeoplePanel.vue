<script setup lang="ts">
import { useI18n } from 'vue-i18n';
import { userColor } from '@vttrpg/shared';
import { useTableStore } from '../../stores/table.js';

const { t } = useI18n();
const table = useTableStore();
</script>

<template>
  <ul class="list people">
    <li v-for="m in table.members" :key="m.userId" class="row">
      <span class="dot" :style="{ background: m.online ? userColor(m.userId) : 'transparent' }" />
      <span class="grow">
        {{ m.displayName }}
        <span v-if="m.userId === table.me?.userId" class="muted small"
          >({{ t('game.players.you') }})</span
        >
      </span>
      <span class="muted small"
        >{{ t(`roles.${m.role}`) }} ·
        {{ m.online ? t('game.players.online') : t('game.players.offline') }}</span
      >
    </li>
  </ul>
</template>

<style scoped>
.people {
  padding: 0.5rem 0.9rem;
}
.dot {
  width: 0.65rem;
  height: 0.65rem;
  border-radius: 50%;
  border: 1px solid var(--muted);
}
</style>
