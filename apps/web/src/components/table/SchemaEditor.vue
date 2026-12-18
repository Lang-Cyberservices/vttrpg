<script setup lang="ts">
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { useLocalized } from '../../composables/localized.js';
import {
  FIELD_TYPES,
  FIELD_VISIBILITIES,
  SystemConfigSchema,
  type FieldDefInput,
  type FieldType,
  type FieldVisibility,
} from '@vttrpg/shared';
import { useTableStore } from '../../stores/table.js';

const emit = defineEmits<{ close: [] }>();
const { t } = useI18n();
const table = useTableStore();
const L = useLocalized();

interface Row {
  uid: number;
  key: string;
  label: string;
  type: FieldType;
  group: string;
  visibility: FieldVisibility;
  formula: string;
  maxFormula: string;
  default: string;
  defaultMax: string;
}

let uid = 0;
const rows = ref<Row[]>(
  (table.system?.customFields ?? []).map((f) => ({
    uid: ++uid,
    key: f.key,
    label: L(f.label),
    type: f.type,
    group: f.group,
    visibility: f.visibility,
    formula: f.formula ?? '',
    maxFormula: f.maxFormula ?? '',
    default: f.default === undefined ? '' : String(f.default),
    defaultMax: f.defaultMax === undefined ? '' : String(f.defaultMax),
  })),
);
const issues = ref<Record<string, string>>({});
const error = ref('');
const busy = ref(false);

function add(): void {
  const n = rows.value.length + 1;
  rows.value.push({
    uid: ++uid,
    key: `campo${n}`,
    label: `Campo ${n}`,
    type: 'number',
    group: rows.value[rows.value.length - 1]?.group ?? '',
    visibility: 'observer',
    formula: '',
    maxFormula: '',
    default: '',
    defaultMax: '',
  });
}
function move(i: number, delta: number): void {
  const j = i + delta;
  if (j < 0 || j >= rows.value.length) return;
  const list = [...rows.value];
  [list[i], list[j]] = [list[j]!, list[i]!];
  rows.value = list;
}

function toField(r: Row): FieldDefInput {
  const f: FieldDefInput = {
    key: r.key.trim(),
    label: r.label,
    type: r.type,
    group: r.group,
    visibility: r.visibility,
  };
  if (r.type === 'number' && r.formula.trim()) f.formula = r.formula.trim();
  if (r.type === 'resource' && r.maxFormula.trim()) f.maxFormula = r.maxFormula.trim();
  if (r.default !== '') {
    if (r.type === 'text') f.default = r.default;
    else if (r.type === 'boolean') f.default = r.default === 'true';
    else if (!(r.type === 'number' && f.formula)) f.default = Number(r.default);
  }
  if (r.type === 'resource' && r.defaultMax !== '' && !f.maxFormula) {
    f.defaultMax = Number(r.defaultMax);
  }
  return f;
}

const issueFor = (i: number, prop: string) => issues.value[`${i}.${prop}`];
const rowHasIssue = (i: number) => Object.keys(issues.value).some((k) => k.startsWith(`${i}.`));
const hasIssues = computed(() => Object.keys(issues.value).length > 0);

async function save(): Promise<void> {
  error.value = '';
  issues.value = {};
  const parsed = SystemConfigSchema.safeParse({ fields: rows.value.map(toField) });
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      const [, i, prop] = issue.path;
      issues.value[`${String(i)}.${String(prop ?? 'key')}`] = issue.message;
    }
    return;
  }
  busy.value = true;
  try {
    await table.updateSystem(parsed.data);
    table.flash(t('game.schema.saved'));
    emit('close');
  } catch (err) {
    error.value = err instanceof Error ? err.message : String(err);
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <div class="overlay" @click.self="emit('close')">
    <form class="dialog" role="dialog" :aria-label="t('game.schema.title')" @submit.prevent="save">
      <header class="row">
        <h2 class="grow">{{ t('game.schema.title') }}</h2>
        <button type="button" class="icon" :aria-label="t('common.close')" @click="emit('close')">
          ✕
        </button>
      </header>
      <p class="muted small">{{ t('game.schema.intro') }}</p>
      <p v-if="error" class="status error small" role="alert">{{ error }}</p>

      <div class="rows">
        <div v-for="(r, i) in rows" :key="r.uid" class="field-row" :class="{ bad: rowHasIssue(i) }">
          <label>
            {{ t('game.schema.label') }}
            <input v-model="r.label" maxlength="60" required />
          </label>
          <label>
            {{ t('game.schema.key') }}
            <input v-model="r.key" class="mono" maxlength="32" required />
            <span v-if="issueFor(i, 'key')" class="issue">{{ issueFor(i, 'key') }}</span>
          </label>
          <label>
            {{ t('game.schema.type') }}
            <select v-model="r.type">
              <option v-for="x in FIELD_TYPES" :key="x" :value="x">
                {{ t(`game.schema.types.${x}`) }}
              </option>
            </select>
          </label>
          <label>
            {{ t('game.schema.group') }}
            <input v-model="r.group" maxlength="40" />
          </label>
          <label>
            {{ t('game.schema.visibility') }}
            <select v-model="r.visibility">
              <option v-for="x in FIELD_VISIBILITIES" :key="x" :value="x">
                {{ t(`game.schema.visibilities.${x}`) }}
              </option>
            </select>
          </label>
          <label v-if="r.type === 'number'" class="wide">
            {{ t('game.schema.formula') }} <span class="muted">({{ t('common.optional') }})</span>
            <input
              v-model="r.formula"
              class="mono"
              maxlength="1000"
              placeholder="floor((forca - 10) / 2)"
            />
            <span v-if="issueFor(i, 'formula')" class="issue">{{ issueFor(i, 'formula') }}</span>
          </label>
          <label v-if="r.type === 'resource'" class="wide">
            {{ t('game.schema.maxFormula') }}
            <span class="muted">({{ t('common.optional') }})</span>
            <input
              v-model="r.maxFormula"
              class="mono"
              maxlength="1000"
              placeholder="10 + nivel * 2"
            />
            <span v-if="issueFor(i, 'maxFormula')" class="issue">{{
              issueFor(i, 'maxFormula')
            }}</span>
          </label>
          <label v-if="!(r.type === 'number' && r.formula)">
            {{ t('game.schema.default') }}
            <select v-if="r.type === 'boolean'" v-model="r.default">
              <option value="">—</option>
              <option value="true">{{ t('game.sheet.yes') }}</option>
              <option value="false">{{ t('game.sheet.no') }}</option>
            </select>
            <input v-else-if="r.type === 'text'" v-model="r.default" maxlength="10000" />
            <input v-else v-model="r.default" type="number" step="any" />
            <span v-if="issueFor(i, 'default')" class="issue">{{ issueFor(i, 'default') }}</span>
          </label>
          <label v-if="r.type === 'resource' && !r.maxFormula">
            {{ t('game.schema.defaultMax') }}
            <input v-model="r.defaultMax" type="number" step="any" />
          </label>
          <div class="row row-actions">
            <button
              type="button"
              class="icon"
              :title="t('game.schema.up')"
              :aria-label="t('game.schema.up')"
              @click="move(i, -1)"
            >
              ↑
            </button>
            <button
              type="button"
              class="icon"
              :title="t('game.schema.down')"
              :aria-label="t('game.schema.down')"
              @click="move(i, 1)"
            >
              ↓
            </button>
            <button
              type="button"
              class="icon"
              :title="t('game.schema.remove')"
              :aria-label="t('game.schema.remove')"
              @click="rows.splice(i, 1)"
            >
              ✕
            </button>
          </div>
        </div>
      </div>

      <footer class="row">
        <button type="button" class="secondary" @click="add">{{ t('game.schema.add') }}</button>
        <span class="grow" />
        <button type="button" class="secondary" @click="emit('close')">
          {{ t('common.cancel') }}
        </button>
        <button type="submit" :disabled="busy">{{ t('common.save') }}</button>
      </footer>
      <p v-if="hasIssues" class="status error small">{{ t('game.schema.fixIssues') }}</p>
    </form>
  </div>
</template>

<style scoped>
.overlay {
  position: fixed;
  inset: 0;
  z-index: 100;
  display: grid;
  place-items: center;
  background: rgb(0 0 0 / 0.55);
}
.dialog {
  width: min(960px, calc(100vw - 2rem));
  max-height: calc(100vh - 2rem);
  overflow: auto;
  display: grid;
  gap: 0.75rem;
  padding: 1rem 1.2rem;
  background: var(--card);
  border: 1px solid var(--border);
  border-radius: 12px;
}
h2 {
  margin: 0;
  font-size: 1.15rem;
}
.rows {
  display: grid;
  gap: 0.6rem;
}
.field-row {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 0.4rem 0.6rem;
  padding: 0.6rem;
  border: 1px solid var(--border);
  border-radius: 8px;
}
.field-row.bad {
  border-color: var(--error);
}
.field-row label {
  display: grid;
  gap: 0.15rem;
  font-size: 0.85rem;
}
.field-row .wide {
  grid-column: span 2;
}
.field-row :is(input, select) {
  box-sizing: border-box;
  width: 100%;
  min-width: 0;
}
.row-actions {
  align-self: end;
  justify-content: flex-end;
  grid-column: -2 / -1;
}
.issue {
  color: var(--error);
  font-size: 0.8rem;
}
@media (max-width: 700px) {
  .field-row {
    grid-template-columns: 1fr 1fr;
  }
}
</style>
