<script setup lang="ts">
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { barValue, userColor, type PresenceMemberDto } from '@vttrpg/shared';
import { useTableStore } from '../../stores/table.js';

/**
 * Lugares à mesa (modo teatro): cada jogador aparece com o cartão do seu
 * personagem na borda da mesa. Clicar abre a ficha (se você pode vê-la).
 */
const { t } = useI18n();
const table = useTableStore();

const HIDDEN_KEY = 'vtt:seats-hidden';
const hidden = ref(readHidden());

function readHidden(): boolean {
  try {
    return localStorage.getItem(HIDDEN_KEY) === '1';
  } catch {
    return false;
  }
}

function toggle(): void {
  hidden.value = !hidden.value;
  try {
    localStorage.setItem(HIDDEN_KEY, hidden.value ? '1' : '0');
  } catch {
    // Sem armazenamento: só vale nesta visita.
  }
}

interface Seat {
  member: PresenceMemberDto;
  /** A ficha que posso abrir (null = não vejo esse ator). */
  actorId: number | null;
  bar: { value: number; max: number } | null;
}

const seats = computed<Seat[]>(() =>
  table.members
    .filter((m) => m.role === 'player')
    .map((member) => {
      const actor = member.seat ? table.actorsById.get(member.seat.actorId) : undefined;
      // A barra é o primeiro recurso da ficha (em geral, os PV).
      const key =
        table.actorType(actor?.type)?.fields.find((f) => f.type === 'resource')?.key ?? null;
      return {
        member,
        actorId: actor?.id ?? null,
        bar: actor ? barValue(actor.values, key) : null,
      };
    }),
);

function open(seat: Seat): void {
  if (seat.actorId !== null) table.openSheet({ kind: 'actor', id: seat.actorId });
}

const initials = (name: string) =>
  name
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((p) => p[0] ?? '')
    .join('')
    .toUpperCase() || '?';
</script>

<template>
  <div v-if="seats.length" class="seats" :class="{ hidden }">
    <button
      type="button"
      class="toggle"
      :title="hidden ? t('game.theater.showSeats') : t('game.theater.hideSeats')"
      :aria-label="hidden ? t('game.theater.showSeats') : t('game.theater.hideSeats')"
      :aria-expanded="!hidden"
      @click="toggle"
    >
      {{ hidden ? '▴' : '▾' }} 🪑
    </button>
    <ul v-if="!hidden" class="row-of-seats">
      <li v-for="s in seats" :key="s.member.userId">
        <button
          type="button"
          class="seat"
          :class="{ offline: !s.member.online, clickable: s.actorId !== null }"
          :disabled="s.actorId === null"
          :title="
            s.member.seat
              ? `${s.member.seat.name} — ${s.member.displayName}`
              : t('game.theater.noCharacter', { name: s.member.displayName })
          "
          @click="open(s)"
        >
          <span class="portrait">
            <img v-if="s.member.seat?.imageUrl" :src="s.member.seat.imageUrl" alt="" />
            <span v-else class="initials">{{
              initials(s.member.seat?.name ?? s.member.displayName)
            }}</span>
            <span
              class="dot"
              :style="{ background: s.member.online ? userColor(s.member.userId) : '#555' }"
            />
          </span>
          <span class="name">{{ s.member.seat?.name ?? '—' }}</span>
          <span class="player">{{ s.member.displayName }}</span>
          <span v-if="s.bar" class="bar" :title="`${s.bar.value}/${s.bar.max}`">
            <span
              class="fill"
              :style="{
                width: `${s.bar.max > 0 ? Math.max(0, Math.min(1, s.bar.value / s.bar.max)) * 100 : 0}%`,
              }"
            />
          </span>
        </button>
      </li>
    </ul>
    <p
      v-if="
        !hidden &&
        table.me?.role === 'player' &&
        !table.members.find((m) => m.userId === table.me?.userId)?.seat
      "
      class="hint"
    >
      {{ t('game.theater.pickCharacter') }}
    </p>
  </div>
</template>

<style scoped>
.seats {
  position: absolute;
  left: 50%;
  bottom: 4.2rem;
  transform: translateX(-50%);
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 0.3rem;
  z-index: 5;
  max-width: calc(100% - 7rem);
  pointer-events: none;
}
.seats > * {
  pointer-events: auto;
}
.toggle {
  padding: 0.05rem 0.6rem;
  font-size: 0.75rem;
  border-radius: 999px;
  background: rgb(20 18 28 / 0.8);
  border: 1px solid var(--border);
  color: var(--fg);
}
.row-of-seats {
  display: flex;
  gap: 0.6rem;
  margin: 0;
  padding: 0;
  list-style: none;
  overflow-x: auto;
  max-width: 100%;
}
.seat {
  display: grid;
  justify-items: center;
  gap: 0.1rem;
  width: 6rem;
  padding: 0.4rem 0.35rem 0.45rem;
  border-radius: 10px;
  border: 2px solid #d9b26a;
  background: linear-gradient(#2a1d12, #1a120b);
  color: #f5e6c8;
  box-shadow: 0 6px 14px rgb(0 0 0 / 0.5);
  cursor: default;
  opacity: 1;
}
.seat.clickable {
  cursor: pointer;
}
.seat.clickable:hover {
  transform: translateY(-3px);
}
.seat:disabled {
  opacity: 1;
}
.seat.offline {
  filter: grayscale(0.7) brightness(0.8);
}
.portrait {
  position: relative;
  width: 4rem;
  height: 4.6rem;
  border-radius: 6px;
  overflow: hidden;
  background: #4a3423;
  display: grid;
  place-items: center;
}
.portrait img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}
.initials {
  font-size: 1.4rem;
  font-weight: 700;
}
.dot {
  position: absolute;
  right: 3px;
  bottom: 3px;
  width: 0.6rem;
  height: 0.6rem;
  border-radius: 50%;
  border: 1px solid #000;
}
.name {
  max-width: 100%;
  font-size: 0.8rem;
  font-weight: 600;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.player {
  max-width: 100%;
  font-size: 0.68rem;
  opacity: 0.75;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.bar {
  width: 100%;
  height: 5px;
  border-radius: 3px;
  background: rgb(0 0 0 / 0.6);
  overflow: hidden;
}
.fill {
  display: block;
  height: 100%;
  background: #22c55e;
}
.hint {
  margin: 0;
  padding: 0.2rem 0.7rem;
  border-radius: 999px;
  background: rgb(20 18 28 / 0.85);
  font-size: 0.8rem;
}
</style>
