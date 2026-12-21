<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import type { AppliedModifier, FieldDef, SheetValue, SheetValues } from '@vttrpg/shared';
import { useLocalized } from '../../composables/localized.js';

/**
 * Um campo da ficha. Em layouts declarados pode vir com um valor secundário
 * (`sub`, ex.: modificador), uma caixa sim/não antes do rótulo (`toggle`, ex.:
 * proficiência) e uma ação ao clicar no rótulo (`rollLabel`).
 */
const props = defineProps<{
  field: FieldDef;
  values: SheetValues;
  errors: Record<string, string>;
  editable: boolean;
  idBase: string;
  sub?: FieldDef;
  toggle?: FieldDef;
  rollLabel?: string;
  canRoll?: boolean;
  /** Rótulo em cima do valor (grupos com mais de uma coluna). */
  stacked?: boolean;
  /** Valores antes de itens e efeitos, nos campos modificados. */
  base?: Record<string, number>;
  modifiers?: Record<string, AppliedModifier[]>;
}>();
const emit = defineEmits<{ change: [path: string, value: SheetValue | null]; roll: [] }>();
const { t } = useI18n();
const L = useLocalized();

const f = computed(() => props.field);
const id = computed(() => `${props.idBase}-${f.value.key}`);
const label = computed(() => L(f.value.label));
const error = computed(
  () => props.errors[f.value.key] ?? props.errors[`${f.value.key}.max`] ?? null,
);
/** Formato "atributo": rótulo em cima, valor grande, secundário embaixo. */
const stat = computed(() => !!props.sub);

/** Campo modificado por item/efeito: edita-se o base; o final aparece ao lado. */
const modded = (path: string) => !!props.base && Object.hasOwn(props.base, path);
const editValue = (path: string) => (modded(path) ? props.base![path] : props.values[path]);
const OPS: Record<AppliedModifier['op'], string> = {
  add: '+',
  set: '=',
  atLeast: '≥',
  atMost: '≤',
};
function modTitle(path: string): string {
  const list = props.modifiers?.[path] ?? [];
  const sources = list
    .map((m) => `${m.source} ${m.op === 'add' && m.value < 0 ? '' : OPS[m.op]}${m.value}`)
    .join('; ');
  return t('game.sheet.modified', { base: props.base?.[path] ?? '—', sources });
}

function onNumber(path: string, ev: Event): void {
  const el = ev.target as HTMLInputElement;
  const n = el.valueAsNumber;
  if (Number.isFinite(n)) emit('change', path, n);
  else el.value = String(editValue(path) ?? '');
}

const signed = (v: SheetValue | undefined) =>
  typeof v === 'number' && v >= 0 ? `+${v}` : String(v ?? '—');
</script>

<template>
  <div
    class="field"
    :class="[`type-${f.type}`, { stat, stacked: stacked && !stat && !toggle, toggled: !!toggle }]"
  >
    <span class="label-row">
      <input
        v-if="toggle && toggle.key in values"
        type="checkbox"
        class="toggle"
        :checked="values[toggle.key] === true"
        :disabled="!editable"
        :title="L(toggle.label)"
        :aria-label="L(toggle.label)"
        @change="emit('change', toggle.key, ($event.target as HTMLInputElement).checked)"
      />
      <button
        v-if="rollLabel && canRoll"
        type="button"
        class="link roll"
        :title="rollLabel"
        @click="emit('roll')"
      >
        🎲 {{ label }}
      </button>
      <label v-else :for="id">{{ label }}</label>
      <span v-if="error" class="warn" :title="error">⚠</span>
    </span>

    <span v-if="f.type === 'resource'" class="resource">
      <input
        :id="id"
        type="number"
        :value="values[`${f.key}.value`]"
        :disabled="!editable"
        @change="onNumber(`${f.key}.value`, $event)"
      />
      <span class="muted">/</span>
      <input
        type="number"
        :value="editValue(`${f.key}.max`)"
        :disabled="!editable || !!f.maxFormula"
        :title="f.maxFormula ? t('game.sheet.derived', { formula: f.maxFormula }) : undefined"
        :aria-label="`${label} (${t('game.sheet.max')})`"
        @change="onNumber(`${f.key}.max`, $event)"
      />
      <output v-if="modded(`${f.key}.max`)" class="modded" :title="modTitle(`${f.key}.max`)">
        {{ values[`${f.key}.max`] }}
      </output>
    </span>
    <output
      v-else-if="f.formula"
      :id="id"
      class="derived"
      :class="{ 'is-modded': modded(f.key) }"
      :title="modded(f.key) ? modTitle(f.key) : t('game.sheet.derived', { formula: f.formula })"
    >
      {{ toggle ? signed(values[f.key]) : (values[f.key] ?? '—') }}
    </output>
    <span v-else-if="f.type === 'number'" class="number">
      <input
        :id="id"
        type="number"
        :value="editValue(f.key)"
        :disabled="!editable"
        @change="onNumber(f.key, $event)"
      />
      <output v-if="modded(f.key)" class="modded" :title="modTitle(f.key)">
        {{ values[f.key] }}
      </output>
    </span>
    <input
      v-else-if="f.type === 'boolean'"
      :id="id"
      type="checkbox"
      :checked="values[f.key] === true"
      :disabled="!editable"
      @change="emit('change', f.key, ($event.target as HTMLInputElement).checked)"
    />
    <textarea
      v-else
      :id="id"
      :value="String(values[f.key] ?? '')"
      :disabled="!editable"
      :rows="stacked ? 1 : 3"
      maxlength="10000"
      @change="emit('change', f.key, ($event.target as HTMLTextAreaElement).value)"
    />

    <output
      v-if="sub && sub.key in values"
      class="sub"
      :title="sub.formula ? t('game.sheet.derived', { formula: sub.formula }) : L(sub.label)"
    >
      {{ signed(values[sub.key]) }}
    </output>
  </div>
</template>

<style scoped>
.number {
  display: flex;
  align-items: center;
  gap: 0.3rem;
  min-width: 0;
}
.number input {
  flex: 1;
  min-width: 0;
}
.modded {
  flex: none;
  padding: 0 0.35rem;
  border-radius: 6px;
  font-weight: 600;
  background: color-mix(in srgb, var(--accent) 25%, transparent);
  border: 1px solid var(--accent);
  cursor: help;
}
.is-modded {
  color: var(--accent);
  cursor: help;
}
.field {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(4.5rem, 9.5rem);
  align-items: center;
  gap: 0.5rem;
  min-width: 0;
}
.field.type-text {
  grid-template-columns: minmax(0, 1fr);
}
.field.stacked {
  grid-template-columns: minmax(0, 1fr);
  gap: 0.15rem;
}
.field.toggled {
  grid-template-columns: minmax(0, 1fr) 3.2rem;
}
.field.stat {
  grid-template-columns: minmax(0, 1fr);
  justify-items: center;
  text-align: center;
  gap: 0.15rem;
  padding: 0.3rem;
  border: 1px solid var(--border);
  border-radius: 8px;
}
.field.stat input[type='number'] {
  width: 4rem;
  text-align: center;
}
.label-row {
  display: flex;
  align-items: center;
  gap: 0.3rem;
  min-width: 0;
  font-size: 0.9rem;
}
.label-row label,
.label-row .roll {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.stat .label-row {
  font-size: 0.8rem;
}
.roll {
  padding: 0;
  background: none;
  color: var(--accent);
  text-align: left;
  font: inherit;
  cursor: pointer;
}
.roll:hover {
  text-decoration: underline;
}
.toggle {
  margin: 0;
}
input[type='number'] {
  width: 100%;
  box-sizing: border-box;
  min-width: 0;
}
input[type='checkbox'] {
  justify-self: start;
}
.resource {
  display: flex;
  align-items: center;
  gap: 0.25rem;
}
.resource input {
  min-width: 0;
}
.derived {
  font-weight: 600;
  padding: 0.3rem 0.5rem;
  border-radius: 6px;
  background: color-mix(in srgb, var(--accent) 14%, transparent);
  cursor: help;
  text-align: center;
}
.sub {
  font-weight: 600;
  font-size: 0.95rem;
  padding: 0.05rem 0.5rem;
  border-radius: 999px;
  background: color-mix(in srgb, var(--accent) 14%, transparent);
  cursor: help;
}
.warn {
  color: #d97706;
  cursor: help;
}
textarea {
  width: 100%;
  box-sizing: border-box;
  resize: vertical;
  font: inherit;
}
</style>
