<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { diceAnimation } from '../../composables/dice-animation.js';
import {
  buildExpression,
  describePool,
  TRAY_DICE,
  type DicePool,
  type TrayDie,
} from '../../game/dice-pool.js';
import { useTableStore } from '../../stores/table.js';

const { t } = useI18n();
const table = useTableStore();

const open = ref(false);
const root = ref<HTMLElement | null>(null);
const pool = ref<DicePool>({});
const modifier = ref(0);
const busy = ref(false);

const name = (s: TrayDie): string => (s === 100 ? 'd%' : `d${s}`);
const poolExpr = computed(() => buildExpression(pool.value, modifier.value));
const poolText = computed(() => describePool(pool.value, modifier.value));
const poolEntries = computed(() =>
  TRAY_DICE.flatMap((s) => (pool.value[s] ? [{ sides: s, count: pool.value[s] }] : [])),
);
const canRoll = computed(() => table.connected && !table.readOnly && !busy.value);

/** Contorno de cada dado no botão (viewBox 0 0 24 24). */
const ICON: Record<TrayDie, string> = {
  4: '12,2 22,20 2,20',
  6: '4,4 20,4 20,20 4,20',
  8: '12,1 22,12 12,23 2,12',
  10: '12,1 22,10 12,23 2,10',
  12: '12,1 22.5,8.6 18.5,21 5.5,21 1.5,8.6',
  20: '12,1 21.5,6.5 21.5,17.5 12,23 2.5,17.5 2.5,6.5',
  100: '12,1 22,10 12,23 2,10',
};

async function send(expression: string): Promise<void> {
  if (!canRoll.value) return;
  busy.value = true;
  try {
    await table.roll(expression, table.rollVisibility);
  } catch (err) {
    table.flash(err instanceof Error ? err.message : String(err));
  } finally {
    busy.value = false;
  }
}

/** Clique rola 1 dado na hora; Shift+clique junta ao conjunto. */
function onDie(sides: TrayDie, e: MouseEvent): void {
  if (e.shiftKey) {
    pool.value = { ...pool.value, [sides]: (pool.value[sides] ?? 0) + 1 };
    return;
  }
  void send(`1${name(sides)}`);
}

function removeOne(sides: TrayDie): void {
  const n = (pool.value[sides] ?? 0) - 1;
  const next = { ...pool.value };
  if (n > 0) next[sides] = n;
  else delete next[sides];
  pool.value = next;
}

function clear(): void {
  pool.value = {};
  modifier.value = 0;
}

async function rollPool(): Promise<void> {
  if (!poolExpr.value) return;
  await send(poolExpr.value);
  clear();
}

function onOutside(e: PointerEvent): void {
  if (root.value && !root.value.contains(e.target as Node)) open.value = false;
}
function onEsc(e: KeyboardEvent): void {
  if (e.key === 'Escape') open.value = false;
}
watch(open, (on) => {
  if (on) {
    document.addEventListener('pointerdown', onOutside, true);
    window.addEventListener('keydown', onEsc);
  } else {
    document.removeEventListener('pointerdown', onOutside, true);
    window.removeEventListener('keydown', onEsc);
  }
});
onBeforeUnmount(() => {
  document.removeEventListener('pointerdown', onOutside, true);
  window.removeEventListener('keydown', onEsc);
});
</script>

<template>
  <div ref="root" class="dice-tray">
    <button
      type="button"
      class="icon"
      :class="{ active: open }"
      :title="t('game.dice.title')"
      :aria-label="t('game.dice.title')"
      :aria-expanded="open"
      aria-haspopup="dialog"
      @click="open = !open"
    >
      🎲
    </button>

    <div v-if="open" class="popover" role="dialog" :aria-label="t('game.dice.title')">
      <div class="dice">
        <button
          v-for="s in TRAY_DICE"
          :key="s"
          type="button"
          class="die"
          :disabled="!canRoll"
          :title="t('game.dice.die', { die: name(s) })"
          :aria-label="t('game.dice.die', { die: name(s) })"
          @click="onDie(s, $event)"
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <polygon :points="ICON[s]" />
          </svg>
          <span>{{ s === 100 ? '%' : s }}</span>
        </button>
      </div>

      <p class="small muted hint">{{ t('game.dice.poolHint') }}</p>

      <div v-if="poolEntries.length" class="pool">
        <div class="chips" :aria-label="t('game.dice.pool')">
          <button
            v-for="e in poolEntries"
            :key="e.sides"
            type="button"
            class="chip"
            :title="t('game.dice.remove', { die: name(e.sides) })"
            @click="removeOne(e.sides)"
            @contextmenu.prevent="removeOne(e.sides)"
          >
            {{ e.count }}{{ name(e.sides) }}
          </button>
        </div>
        <label class="small muted mod">
          {{ t('game.dice.modifier') }}
          <input v-model.number="modifier" type="number" step="1" min="-999" max="999" />
        </label>
        <div class="row">
          <button type="button" class="grow" :disabled="!canRoll || !poolExpr" @click="rollPool">
            {{ t('game.dice.roll', { expr: poolText }) }}
          </button>
          <button type="button" class="secondary" @click="clear">{{ t('game.dice.clear') }}</button>
        </div>
      </div>

      <label class="small muted">
        {{ t('game.chat.rollVisibility') }}
        <select v-model="table.rollVisibility" :disabled="table.readOnly">
          <option value="public">{{ t('game.chat.visibility.public') }}</option>
          <option value="gm">{{ t('game.chat.visibility.gm') }}</option>
          <option value="blind">{{ t('game.chat.visibility.blind') }}</option>
        </select>
      </label>
      <label class="small check">
        <input v-model="diceAnimation" type="checkbox" />
        {{ t('game.dice.animate') }}
      </label>
    </div>
  </div>
</template>

<style scoped>
.dice-tray {
  position: relative;
}
.popover {
  position: absolute;
  top: 0;
  left: calc(100% + 0.6rem);
  z-index: 16;
  width: 15.5rem;
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
  padding: 0.65rem;
  border-radius: 10px;
  background: var(--card);
  border: 1px solid var(--border);
  box-shadow: 0 6px 24px rgb(0 0 0 / 0.25);
}
.dice {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 0.35rem;
}
.die {
  position: relative;
  aspect-ratio: 1;
  padding: 0;
  display: grid;
  place-items: center;
  background: transparent;
  color: var(--fg);
  border: 1px solid var(--border);
  border-radius: 8px;
}
.die:hover:not(:disabled) {
  border-color: var(--accent);
}
.die svg {
  position: absolute;
  inset: 12%;
  width: 76%;
  height: 76%;
  fill: color-mix(in srgb, var(--accent) 22%, transparent);
  stroke: var(--accent);
  stroke-width: 1.4;
  stroke-linejoin: round;
}
.die span {
  position: relative;
  font-weight: 700;
  font-size: 0.8rem;
}
.hint {
  margin: 0;
}
.pool {
  display: flex;
  flex-direction: column;
  gap: 0.4rem;
}
.chips {
  display: flex;
  flex-wrap: wrap;
  gap: 0.3rem;
}
.chip {
  padding: 0.15rem 0.5rem;
  border-radius: 999px;
  font-size: 0.8rem;
}
.mod {
  display: flex;
  align-items: center;
  gap: 0.4rem;
}
.mod input {
  width: 5rem;
}
.row {
  display: flex;
  gap: 0.4rem;
}
.grow {
  flex: 1;
}
.check {
  display: flex;
  align-items: center;
  gap: 0.4rem;
}
</style>
