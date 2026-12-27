<script setup lang="ts">
import { ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { userColor, type PresenceMemberDto } from '@vttrpg/shared';
import { useTableStore } from '../../stores/table.js';

const { t } = useI18n();
const table = useTableStore();
const error = ref('');

/** Mestre: com que personagem o jogador senta à mesa (vazio = o primeiro que ele possui). */
function setSeat(m: PresenceMemberDto, value: string): void {
  error.value = '';
  table
    .setSeat(value === '' ? null : Number(value), m.userId)
    .catch((e: Error) => (error.value = e.message));
}
</script>

<template>
  <p v-if="error" class="status error small" role="alert">{{ error }}</p>
  <ul class="list people">
    <li v-for="m in table.members" :key="m.userId" class="person">
      <div class="row">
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
      </div>
      <label v-if="m.role === 'player' && table.isGm" class="seat small">
        🪑 {{ t('game.theater.seatOf') }}
        <select
          :value="m.seat?.actorId ?? ''"
          :disabled="table.readOnly"
          @change="setSeat(m, ($event.target as HTMLSelectElement).value)"
        >
          <option value="">{{ t('game.theater.seatAuto') }}</option>
          <option v-for="a in table.actors" :key="a.id" :value="a.id">{{ a.name }}</option>
        </select>
      </label>
      <span v-else-if="m.seat" class="muted small">🪑 {{ m.seat.name }}</span>
    </li>
  </ul>
</template>

<style scoped>
.people {
  padding: 0.5rem 0.9rem;
}
.person {
  display: grid;
  gap: 0.2rem;
}
.dot {
  width: 0.65rem;
  height: 0.65rem;
  border-radius: 50%;
  border: 1px solid var(--muted);
}
.seat {
  display: flex;
  align-items: center;
  gap: 0.4rem;
  padding-left: 1.15rem;
}
.seat select {
  flex: 1;
  min-width: 0;
}
</style>
