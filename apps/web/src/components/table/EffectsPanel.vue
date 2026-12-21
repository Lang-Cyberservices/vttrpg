<script setup lang="ts">
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import type { EffectUnit } from '@vttrpg/shared';
import { useLocalized } from '../../composables/localized.js';
import { useTableStore, type SheetTarget } from '../../stores/table.js';

/** Condições e efeitos com duração (RN-064/RN-065) de um ator ou token não vinculado. */
interface EffectView {
  id: number;
  name: string;
  icon: string;
  unit: EffectUnit;
  remaining: number | null;
  conditionId?: string | null;
  expiresAt?: string | null;
  hidden?: boolean;
}
const props = defineProps<{ target: SheetTarget; effects: EffectView[]; editable: boolean }>();
const { t, d } = useI18n();
const L = useLocalized();
const table = useTableStore();

const error = ref('');
const pick = ref('');
const name = ref('');
const unit = ref<EffectUnit>('unlimited');
const amount = ref(1);
const hidden = ref(false);
const conditions = computed(() => table.system?.conditions ?? []);
const units: EffectUnit[] = ['unlimited', 'rounds', 'turns', 'seconds'];

function label(e: EffectView): string {
  const cond = e.conditionId ? conditions.value.find((c) => c.id === e.conditionId) : undefined;
  return cond ? L(cond.label) : e.name;
}
function left(e: EffectView): string {
  if (e.unit === 'rounds' || e.unit === 'turns') {
    return t(`game.effects.left.${e.unit}`, { n: e.remaining ?? 0 });
  }
  if (e.unit === 'seconds' && e.expiresAt) {
    return t('game.effects.left.seconds', { time: d(new Date(e.expiresAt), 'time') });
  }
  return '';
}

async function add(): Promise<void> {
  if (!pick.value) return;
  error.value = '';
  const custom = pick.value === '__custom';
  if (custom && !name.value.trim()) return;
  try {
    await table.addEffect({
      ...(props.target.kind === 'actor'
        ? { actorId: props.target.id }
        : { tokenId: props.target.id }),
      ...(custom ? { name: name.value.trim() } : { conditionId: pick.value }),
      unit: unit.value,
      ...(unit.value === 'unlimited' ? {} : { amount: Math.max(1, Math.floor(amount.value)) }),
      hidden: table.isGm && hidden.value,
    });
    pick.value = '';
    name.value = '';
  } catch (err) {
    error.value = err instanceof Error ? err.message : String(err);
  }
}

async function remove(id: number): Promise<void> {
  error.value = '';
  try {
    await table.removeEffect(id);
  } catch (err) {
    error.value = err instanceof Error ? err.message : String(err);
  }
}
</script>

<template>
  <fieldset class="group effects">
    <legend>{{ t('game.effects.title') }}</legend>
    <p v-if="error" class="status error small" role="alert">{{ error }}</p>
    <p v-if="effects.length === 0" class="muted small">{{ t('game.effects.empty') }}</p>
    <ul v-else class="chips">
      <li v-for="e in effects" :key="e.id" :class="{ hidden: e.hidden }">
        <span aria-hidden="true">{{ e.icon }}</span>
        <span>{{ label(e) }}</span>
        <span v-if="left(e)" class="muted small">{{ left(e) }}</span>
        <button
          v-if="editable"
          type="button"
          class="icon"
          :title="t('game.effects.remove')"
          :aria-label="`${t('game.effects.remove')}: ${label(e)}`"
          @click="remove(e.id)"
        >
          ✕
        </button>
      </li>
    </ul>
    <form v-if="editable" class="add" @submit.prevent="add">
      <select v-model="pick" :aria-label="t('game.effects.condition')">
        <option value="" disabled>{{ t('game.effects.condition') }}</option>
        <option v-for="c in conditions" :key="c.id" :value="c.id">
          {{ c.icon }} {{ L(c.label) }}
        </option>
        <option value="__custom">{{ t('game.effects.custom') }}</option>
      </select>
      <input
        v-if="pick === '__custom'"
        v-model="name"
        maxlength="60"
        :placeholder="t('game.effects.name')"
        :aria-label="t('game.effects.name')"
      />
      <div class="duration">
        <select v-model="unit" :aria-label="t('game.effects.duration')">
          <option v-for="u in units" :key="u" :value="u">{{ t(`game.effects.units.${u}`) }}</option>
        </select>
        <input
          v-if="unit !== 'unlimited'"
          v-model.number="amount"
          type="number"
          min="1"
          :aria-label="t('game.effects.duration')"
        />
        <button type="submit" :disabled="!pick">{{ t('game.effects.add') }}</button>
      </div>
      <label v-if="table.isGm" class="small check">
        <input v-model="hidden" type="checkbox" /> {{ t('game.effects.hidden') }}
      </label>
    </form>
  </fieldset>
</template>

<style scoped>
.effects {
  grid-template-columns: minmax(0, 1fr);
}
.chips {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-wrap: wrap;
  gap: 0.3rem;
}
.chips li {
  display: inline-flex;
  align-items: center;
  gap: 0.3rem;
  padding: 0.1rem 0.25rem 0.1rem 0.5rem;
  border: 1px solid var(--border);
  border-radius: 999px;
  font-size: 0.85rem;
}
.chips li.hidden {
  border-style: dashed;
  opacity: 0.8;
}
.chips .icon {
  width: 1.4rem;
  height: 1.4rem;
  font-size: 0.7rem;
}
.add {
  display: grid;
  gap: 0.3rem;
}
.duration {
  display: flex;
  gap: 0.3rem;
}
.duration select {
  flex: 1;
  min-width: 0;
}
.duration input {
  width: 4.5rem;
}
.check {
  display: flex;
  align-items: center;
  gap: 0.35rem;
}
</style>
