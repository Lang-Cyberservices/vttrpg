<script setup lang="ts">
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import type { CombatantDto } from '@vttrpg/shared';
import { useTableStore } from '../../stores/table.js';

/** Rastreador de combate (RN-060..063): ordem, rodada, vez e controles. */
const { t } = useI18n();
const table = useTableStore();
const collapsed = ref(false);
const error = ref('');

const c = computed(() => table.combat);
const active = computed(() => c.value?.combatants.find((x) => x.id === c.value?.activeCombatantId));
const myTurn = computed(() => !!active.value?.canAct && !table.isGm);
const mineToRoll = computed(
  () => !table.isGm && !!c.value?.combatants.some((x) => x.canAct && x.initiative === null),
);
const busy = ref(false);

async function run(fn: () => Promise<unknown>): Promise<void> {
  if (busy.value) return;
  busy.value = true;
  error.value = '';
  try {
    await fn();
  } catch (err) {
    error.value = err instanceof Error ? err.message : String(err);
  } finally {
    busy.value = false;
  }
}

function onInitiative(x: CombatantDto, ev: Event): void {
  const el = ev.target as HTMLInputElement;
  const v = el.value.trim() === '' ? null : el.valueAsNumber;
  if (v !== null && !Number.isFinite(v)) return;
  void run(() => table.updateCombatant(x.id, { initiative: v }));
}

function end(): void {
  if (confirm(t('game.combat.confirmEnd'))) void run(() => table.endCombat());
}

function select(x: CombatantDto): void {
  if (table.tokens.some((tk) => tk.id === x.tokenId)) table.selectedTokenId = x.tokenId;
}
</script>

<template>
  <section v-if="c" class="tracker" :aria-label="t('game.combat.title')">
    <header class="head">
      <strong class="grow">
        ⚔ {{ c.started ? t('game.combat.round', { n: c.round }) : t('game.combat.notStarted') }}
      </strong>
      <button
        type="button"
        class="icon"
        :title="collapsed ? t('game.combat.expand') : t('game.combat.collapse')"
        :aria-expanded="!collapsed"
        @click="collapsed = !collapsed"
      >
        {{ collapsed ? '▾' : '▴' }}
      </button>
    </header>
    <template v-if="!collapsed">
      <p v-if="error" class="status error small" role="alert">{{ error }}</p>
      <p v-if="c.combatants.length === 0" class="muted small pad">{{ t('game.combat.empty') }}</p>
      <ol class="list-c">
        <li
          v-for="x in c.combatants"
          :key="x.id"
          :class="{ active: x.id === c.activeCombatantId, defeated: x.defeated, hidden: x.hidden }"
        >
          <img v-if="x.imageUrl" :src="x.imageUrl" alt="" class="avatar" />
          <span v-else class="avatar blank" aria-hidden="true" />
          <button type="button" class="link name grow" @click="select(x)">
            {{ x.name || t('game.combat.unknown') }}
          </button>
          <input
            v-if="table.isGm"
            type="number"
            class="ini"
            :value="x.initiative ?? ''"
            :title="t('game.combat.initiative')"
            :aria-label="`${t('game.combat.initiative')}: ${x.name}`"
            @change="onInitiative(x, $event)"
          />
          <span v-else class="ini-ro" :title="t('game.combat.initiative')">
            {{ x.initiative ?? '—' }}
          </span>
          <template v-if="table.isGm && !table.readOnly">
            <button
              type="button"
              class="icon"
              :title="t('game.combat.roll')"
              @click="run(() => table.rollInitiative('ids', [x.id], true))"
            >
              🎲
            </button>
            <button
              type="button"
              class="icon"
              :class="{ on: x.hidden }"
              :title="x.hidden ? t('game.combat.show') : t('game.combat.hide')"
              :aria-pressed="x.hidden"
              @click="run(() => table.updateCombatant(x.id, { hidden: !x.hidden }))"
            >
              👁
            </button>
            <button
              type="button"
              class="icon"
              :class="{ on: x.defeated }"
              :title="t('game.combat.defeated')"
              :aria-pressed="x.defeated"
              @click="run(() => table.updateCombatant(x.id, { defeated: !x.defeated }))"
            >
              ☠
            </button>
            <button
              type="button"
              class="icon"
              :title="t('game.combat.remove')"
              @click="run(() => table.removeCombatant(x.id))"
            >
              ✕
            </button>
          </template>
        </li>
      </ol>

      <div v-if="!table.readOnly" class="controls">
        <template v-if="table.isGm">
          <button
            type="button"
            class="secondary small"
            :disabled="busy"
            @click="run(() => table.rollInitiative('npcs'))"
          >
            {{ t('game.combat.rollNpcs') }}
          </button>
          <button
            type="button"
            class="secondary small"
            :disabled="busy"
            @click="run(() => table.rollInitiative('all'))"
          >
            {{ t('game.combat.rollAll') }}
          </button>
          <button
            v-if="!c.started"
            type="button"
            class="small"
            :disabled="busy || c.combatants.length === 0"
            @click="run(() => table.combatAction('combat:start'))"
          >
            {{ t('game.combat.start') }}
          </button>
          <template v-else>
            <button
              type="button"
              class="secondary small"
              :title="t('game.combat.prev')"
              :aria-label="t('game.combat.prev')"
              :disabled="busy"
              @click="run(() => table.combatTurn('prev'))"
            >
              ◀
            </button>
            <button
              type="button"
              class="small"
              :title="t('game.combat.next')"
              :aria-label="t('game.combat.next')"
              :disabled="busy"
              @click="run(() => table.combatTurn('next'))"
            >
              ▶
            </button>
          </template>
          <button type="button" class="danger small" :disabled="busy" @click="end">
            {{ t('game.combat.end') }}
          </button>
        </template>
        <template v-else>
          <button
            v-if="mineToRoll"
            type="button"
            class="small"
            :disabled="busy"
            @click="run(() => table.rollInitiative('mine'))"
          >
            {{ t('game.combat.rollMine') }}
          </button>
          <button
            v-if="c.started && myTurn"
            type="button"
            class="small"
            :disabled="busy"
            @click="run(() => table.combatTurn('next'))"
          >
            {{ t('game.combat.endTurn') }}
          </button>
        </template>
      </div>
    </template>
  </section>
</template>

<style scoped>
.tracker {
  position: absolute;
  top: 0.75rem;
  right: 0.75rem;
  width: 270px;
  max-height: calc(100% - 1.5rem);
  display: flex;
  flex-direction: column;
  background: color-mix(in srgb, var(--card) 95%, transparent);
  border: 1px solid var(--border);
  border-radius: 10px;
  box-shadow: 0 8px 24px rgb(0 0 0 / 0.3);
  z-index: 15;
}
.head {
  display: flex;
  align-items: center;
  gap: 0.4rem;
  padding: 0.35rem 0.5rem;
  border-bottom: 1px solid var(--border);
}
.pad {
  padding: 0 0.6rem;
}
.list-c {
  list-style: none;
  margin: 0;
  padding: 0.3rem;
  overflow-y: auto;
  display: grid;
  gap: 0.2rem;
}
.list-c li {
  display: flex;
  align-items: center;
  gap: 0.3rem;
  padding: 0.2rem 0.3rem;
  border-radius: 6px;
  border: 1px solid transparent;
}
.list-c li.active {
  border-color: var(--accent);
  background: color-mix(in srgb, var(--accent) 18%, transparent);
}
.list-c li.defeated .name {
  text-decoration: line-through;
  opacity: 0.6;
}
.list-c li.hidden {
  opacity: 0.65;
}
.avatar {
  width: 1.5rem;
  height: 1.5rem;
  border-radius: 50%;
  object-fit: cover;
  flex: none;
}
.avatar.blank {
  background: var(--border);
}
.name {
  text-align: left;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ini {
  width: 3rem;
  padding: 0.1rem 0.25rem;
}
.ini-ro {
  min-width: 1.5rem;
  text-align: right;
  font-variant-numeric: tabular-nums;
}
.icon {
  width: 1.5rem;
  height: 1.5rem;
  font-size: 0.75rem;
  flex: none;
}
.icon.on {
  outline: 1px solid var(--accent);
}
.controls {
  display: flex;
  flex-wrap: wrap;
  gap: 0.3rem;
  padding: 0.4rem 0.5rem 0.5rem;
  border-top: 1px solid var(--border);
}
.controls button {
  padding: 0.15rem 0.55rem;
  font-size: 0.8rem;
}
</style>
