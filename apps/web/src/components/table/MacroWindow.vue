<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { EFFECT_UNITS, type MacroDto, type MacroKind, type MacroStep } from '@vttrpg/shared';
import { useFloatingWindow } from '../../composables/floating.js';
import { useLocalized } from '../../composables/localized.js';
import { MACRO_DRAG_TYPE, useModulesStore } from '../../stores/modules.js';
import { useTableStore } from '../../stores/table.js';

const { t } = useI18n();
const loc = useLocalized();
const table = useTableStore();
const modules = useModulesStore();
const { pos, z, front, startDrag, onDrag, endDrag } = useFloatingWindow({ x: 16, y: 70 });

const STEP_TYPES = [
  'action',
  'roll',
  'message',
  'modify',
  'damage',
  'heal',
  'consume',
  'condition',
] as const;

interface Draft {
  name: string;
  icon: string;
  kind: MacroKind;
  steps: MacroStep[];
  script: string;
  shared: boolean;
}

const error = ref('');
const output = ref<string[]>([]);
const draft = ref<Draft | null>(null);
const current = computed<MacroDto | null>(() =>
  typeof modules.editing === 'number' ? (modules.macrosById.get(modules.editing) ?? null) : null,
);
const canScript = computed(() => table.isGm || modules.allowPlayerScripts);
const readOnly = computed(
  () => table.readOnly || (current.value !== null && !current.value.canEdit),
);

const actions = computed(() => {
  const seen = new Map<string, string>();
  for (const type of table.system?.actorTypes ?? []) {
    for (const a of type.actions) if (!seen.has(a.id)) seen.set(a.id, loc(a.label));
  }
  return [...seen].map(([id, label]) => ({ id, label }));
});
const conditions = computed(() => table.system?.conditions ?? []);

function blankStep(type: MacroStep['type']): MacroStep {
  switch (type) {
    case 'action':
      return { type, actionId: actions.value[0]?.id ?? '' };
    case 'roll':
      return { type, formula: '1d20' };
    case 'message':
      return { type, text: '{name}' };
    case 'modify':
      return { type, path: '', op: 'add', value: '1' };
    case 'damage':
      return { type, amount: '1d6', half: false };
    case 'heal':
      return { type, amount: '1d8' };
    case 'consume':
      return { type, item: '', amount: 1 };
    case 'condition':
      return { type, conditionId: conditions.value[0]?.id ?? '', unit: 'unlimited' };
  }
}

watch(
  () => [modules.editing, current.value?.version] as const,
  () => {
    error.value = '';
    output.value = [];
    if (modules.editing === 'new') {
      draft.value = {
        name: '',
        icon: '⚡',
        kind: 'steps',
        steps: [blankStep('roll')],
        script: '',
        shared: false,
      };
    } else if (current.value) {
      const m = current.value;
      draft.value = {
        name: m.name,
        icon: m.icon,
        kind: m.kind,
        steps: JSON.parse(JSON.stringify(m.steps)) as MacroStep[],
        script: m.script,
        shared: m.shared,
      };
    } else {
      draft.value = null;
    }
  },
  { immediate: true },
);

function changeType(i: number, type: MacroStep['type']): void {
  draft.value!.steps[i] = blankStep(type);
}
function moveStep(i: number, delta: number): void {
  const list = draft.value!.steps;
  const j = i + delta;
  if (j < 0 || j >= list.length) return;
  [list[i], list[j]] = [list[j]!, list[i]!];
}

async function save(): Promise<void> {
  const d = draft.value!;
  error.value = '';
  const input = {
    name: d.name,
    icon: d.icon || '⚡',
    kind: d.kind,
    steps: d.kind === 'steps' ? d.steps : [],
    script: d.kind === 'script' ? d.script : '',
    shared: d.shared,
  };
  try {
    if (current.value) {
      await modules.updateMacro(current.value.id, current.value.version, input);
    } else {
      const m = await modules.createMacro(input);
      modules.editing = m.id;
    }
  } catch (err) {
    error.value = err instanceof Error ? err.message : String(err);
  }
}

async function remove(): Promise<void> {
  if (!current.value || !confirm(t('game.macros.confirmDelete', { name: current.value.name }))) {
    return;
  }
  try {
    await modules.deleteMacro(current.value.id);
    modules.editing = null;
  } catch (err) {
    error.value = err instanceof Error ? err.message : String(err);
  }
}

async function runCurrent(id: number): Promise<void> {
  error.value = '';
  try {
    const res = await modules.runMacro(id);
    output.value = [...res.rolls.map((r) => `${r.label}: ${r.total}`), ...res.logs];
  } catch (err) {
    error.value = err instanceof Error ? err.message : String(err);
  }
}

function dragMacro(ev: DragEvent, id: number): void {
  ev.dataTransfer?.setData(MACRO_DRAG_TYPE, String(id));
  if (ev.dataTransfer) ev.dataTransfer.effectAllowed = 'link';
}

function close(): void {
  modules.editorOpen = false;
  modules.editing = null;
}
</script>

<template>
  <section
    class="macrowin"
    role="dialog"
    :aria-label="t('game.macros.title')"
    :style="{
      left: `${pos.x}px`,
      top: `${pos.y}px`,
      maxHeight: `calc(100% - ${pos.y + 16}px)`,
      zIndex: z,
    }"
    @pointerdown="front"
  >
    <header
      class="head"
      @pointerdown="startDrag"
      @pointermove="onDrag"
      @pointerup="endDrag"
      @pointercancel="endDrag"
    >
      <span aria-hidden="true">📜</span>
      <strong class="grow">{{ t('game.macros.title') }}</strong>
      <button
        type="button"
        class="icon"
        :title="t('common.close')"
        :aria-label="t('common.close')"
        @click="close"
      >
        ✕
      </button>
    </header>

    <div class="body">
      <aside class="side">
        <button
          v-if="!table.readOnly && table.me?.role !== 'observer'"
          type="button"
          class="small"
          @click="modules.editing = 'new'"
        >
          + {{ t('game.macros.new') }}
        </button>
        <p class="muted small">{{ t('game.macros.dragHint') }}</p>
        <ul class="list">
          <li
            v-for="m in modules.macros"
            :key="m.id"
            draggable="true"
            :class="{ active: m.id === modules.editing }"
            @dragstart="dragMacro($event, m.id)"
          >
            <button type="button" class="link item" @click="modules.editing = m.id">
              <span aria-hidden="true">{{ m.icon }}</span> {{ m.name }}
            </button>
            <span v-if="m.ownerId !== table.me?.userId" class="muted small">{{ m.ownerName }}</span>
          </li>
        </ul>
      </aside>

      <form v-if="draft" class="editor stack" @submit.prevent="save">
        <p v-if="error" class="status error small" role="alert">{{ error }}</p>
        <div class="row">
          <label class="icon-field">
            {{ t('game.macros.icon') }}
            <input v-model="draft.icon" maxlength="8" :disabled="readOnly" />
          </label>
          <label class="grow">
            {{ t('game.macros.name') }}
            <input v-model="draft.name" required maxlength="60" :disabled="readOnly" />
          </label>
        </div>
        <div class="row">
          <label class="inline-check small">
            <input v-model="draft.kind" type="radio" value="steps" :disabled="readOnly" />
            {{ t('game.macros.kinds.steps') }}
          </label>
          <label class="inline-check small">
            <input
              v-model="draft.kind"
              type="radio"
              value="script"
              :disabled="readOnly || (!canScript && draft.kind !== 'script')"
            />
            {{ t('game.macros.kinds.script') }}
          </label>
          <label class="inline-check small">
            <input v-model="draft.shared" type="checkbox" :disabled="readOnly" />
            {{ t('game.macros.shared') }}
          </label>
        </div>

        <template v-if="draft.kind === 'steps'">
          <ol class="steps">
            <li v-for="(s, i) in draft.steps" :key="i" class="card-lite step">
              <div class="row">
                <select
                  :value="s.type"
                  :disabled="readOnly"
                  :aria-label="t('game.macros.stepType')"
                  @change="
                    changeType(i, ($event.target as HTMLSelectElement).value as MacroStep['type'])
                  "
                >
                  <option v-for="x in STEP_TYPES" :key="x" :value="x">
                    {{ t(`game.macros.steps.${x}`) }}
                  </option>
                </select>
                <span class="grow" />
                <template v-if="!readOnly">
                  <button
                    type="button"
                    class="icon"
                    :title="t('game.macros.up')"
                    @click="moveStep(i, -1)"
                  >
                    ↑
                  </button>
                  <button
                    type="button"
                    class="icon"
                    :title="t('game.macros.down')"
                    @click="moveStep(i, 1)"
                  >
                    ↓
                  </button>
                  <button
                    type="button"
                    class="icon"
                    :title="t('common.delete')"
                    :disabled="draft.steps.length === 1"
                    @click="draft.steps.splice(i, 1)"
                  >
                    ✕
                  </button>
                </template>
              </div>
              <fieldset :disabled="readOnly" class="fields">
                <select
                  v-if="s.type === 'action'"
                  v-model="s.actionId"
                  :aria-label="t('game.macros.steps.action')"
                >
                  <option v-for="a in actions" :key="a.id" :value="a.id">{{ a.label }}</option>
                </select>
                <template v-else-if="s.type === 'roll'">
                  <input
                    v-model="s.formula"
                    class="mono"
                    :placeholder="t('game.macros.formula')"
                    required
                  />
                  <input v-model="s.label" :placeholder="t('game.macros.label')" />
                </template>
                <input
                  v-else-if="s.type === 'message'"
                  v-model="s.text"
                  :placeholder="t('game.macros.messageHint')"
                  required
                />
                <template v-else-if="s.type === 'modify'">
                  <input
                    v-model="s.path"
                    class="mono"
                    :placeholder="t('game.macros.path')"
                    required
                  />
                  <select v-model="s.op">
                    <option value="add">+</option>
                    <option value="sub">−</option>
                    <option value="set">=</option>
                  </select>
                  <input
                    v-model="s.value"
                    class="mono"
                    :placeholder="t('game.macros.formula')"
                    required
                  />
                </template>
                <template v-else-if="s.type === 'damage'">
                  <input
                    v-model="s.amount"
                    class="mono"
                    :placeholder="t('game.macros.amount')"
                    required
                  />
                  <label class="inline-check small"
                    ><input v-model="s.half" type="checkbox" /> {{ t('game.macros.half') }}</label
                  >
                </template>
                <input
                  v-else-if="s.type === 'heal'"
                  v-model="s.amount"
                  class="mono"
                  :placeholder="t('game.macros.amount')"
                  required
                />
                <template v-else-if="s.type === 'consume'">
                  <input v-model="s.item" :placeholder="t('game.macros.item')" required />
                  <input v-model.number="s.amount" type="number" min="1" class="num" />
                </template>
                <template v-else-if="s.type === 'condition'">
                  <select v-model="s.conditionId">
                    <option v-for="c in conditions" :key="c.id" :value="c.id">
                      {{ c.icon }} {{ loc(c.label) }}
                    </option>
                  </select>
                  <select v-model="s.unit">
                    <option v-for="u in EFFECT_UNITS" :key="u" :value="u">
                      {{ t(`game.effects.units.${u}`) }}
                    </option>
                  </select>
                  <input
                    v-if="s.unit !== 'unlimited'"
                    v-model.number="s.amount"
                    type="number"
                    min="1"
                    class="num"
                  />
                </template>
              </fieldset>
            </li>
          </ol>
          <button
            v-if="!readOnly && draft.steps.length < 20"
            type="button"
            class="secondary small"
            @click="draft.steps.push(blankStep('roll'))"
          >
            + {{ t('game.macros.addStep') }}
          </button>
          <p class="muted small">{{ t('game.macros.stepsHint') }}</p>
        </template>
        <template v-else>
          <textarea
            v-model="draft.script"
            class="mono script"
            rows="10"
            spellcheck="false"
            :disabled="readOnly"
            :aria-label="t('game.macros.kinds.script')"
          />
          <p class="muted small">{{ t('game.macros.scriptHint') }}</p>
        </template>

        <div class="row">
          <button v-if="!readOnly" type="submit" class="small">{{ t('common.save') }}</button>
          <button
            v-if="current"
            type="button"
            class="secondary small"
            :disabled="table.readOnly"
            @click="runCurrent(current.id)"
          >
            ▶ {{ t('game.macros.run') }}
          </button>
          <span class="grow" />
          <button
            v-if="current?.canEdit && !table.readOnly"
            type="button"
            class="danger small"
            @click="remove"
          >
            {{ t('common.delete') }}
          </button>
        </div>
        <p v-if="current" class="muted small">
          {{
            table.selectedToken
              ? t('game.macros.target', { name: table.selectedToken.name })
              : t('game.macros.noTarget')
          }}
        </p>
        <pre v-if="output.length" class="out small">{{ output.join('\n') }}</pre>
      </form>
      <p v-else class="muted small editor">{{ t('game.macros.pick') }}</p>
    </div>
  </section>
</template>

<style scoped>
.macrowin {
  position: absolute;
  width: min(620px, calc(100% - 2rem));
  display: flex;
  flex-direction: column;
  background: var(--card);
  border: 1px solid var(--border);
  border-radius: 10px;
  box-shadow: 0 10px 30px rgb(0 0 0 / 0.35);
}
.head {
  display: flex;
  align-items: center;
  gap: 0.4rem;
  padding: 0.45rem 0.6rem;
  border-bottom: 1px solid var(--border);
  cursor: move;
  user-select: none;
  touch-action: none;
}
.body {
  display: grid;
  grid-template-columns: minmax(120px, 30%) minmax(0, 1fr);
  min-height: 0;
  overflow: hidden;
}
.side {
  border-right: 1px solid var(--border);
  padding: 0.6rem;
  overflow-y: auto;
  display: grid;
  align-content: start;
  gap: 0.4rem;
}
.side li {
  padding: 0.25rem 0;
  cursor: grab;
}
.side li.active .item {
  font-weight: 600;
}
.item {
  text-align: left;
  color: var(--fg);
}
.editor {
  padding: 0.6rem 0.75rem 0.8rem;
  overflow-y: auto;
  overflow-x: hidden;
}
.editor .row {
  flex-wrap: wrap;
}
.icon-field input {
  width: 3.5rem;
  text-align: center;
}
.steps {
  margin: 0;
  padding-left: 1.2rem;
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 0.4rem;
}
.step {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 0.35rem;
  min-width: 0;
}
.editor .step > .row {
  flex-wrap: nowrap;
}
.step > .row select {
  flex: 0 1 auto;
  min-width: 6.5rem;
}
.fields {
  border: none;
  margin: 0;
  padding: 0;
  min-inline-size: 0;
  display: flex;
  flex-wrap: wrap;
  gap: 0.35rem;
}
.fields input:not([type='checkbox']) {
  flex: 1;
  width: 0;
  min-width: 4.5rem;
}
.fields select {
  max-width: 100%;
}
.num {
  max-width: 5rem;
}
.script {
  width: 100%;
  min-height: 12rem;
}
.out {
  margin: 0;
  padding: 0.4rem 0.6rem;
  background: var(--bg);
  border-radius: 6px;
  white-space: pre-wrap;
}
</style>
