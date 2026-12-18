<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import {
  ACTOR_TYPES,
  OWNERSHIP_LEVELS,
  type ActorType,
  type ChangeLogEntryDto,
  type FieldDef,
  type OwnershipLevel,
  type SheetValue,
} from '@vttrpg/shared';
import { uploadAsset } from '../../api/assets.js';
import { useTableStore, type SheetTarget } from '../../stores/table.js';

const props = defineProps<{ target: SheetTarget; campaignId: number; offset: number }>();
const { t, d } = useI18n();
const table = useTableStore();

const actor = computed(() =>
  props.target.kind === 'actor' ? table.actorsById.get(props.target.id) : undefined,
);
const token = computed(() =>
  props.target.kind === 'token' ? table.tokens.find((x) => x.id === props.target.id) : undefined,
);
const title = computed(() => actor.value?.name ?? token.value?.name ?? '');
const imageUrl = computed(() => actor.value?.imageUrl ?? token.value?.imageUrl ?? null);
const values = computed(() => actor.value?.values ?? token.value?.sheet?.values ?? {});
const errors = computed(() => actor.value?.errors ?? token.value?.sheet?.errors ?? {});
const level = computed<OwnershipLevel>(() =>
  actor.value ? actor.value.myLevel : table.actorLevelOf(token.value?.actorId ?? null),
);
const editable = computed(() => !table.readOnly && level.value === 'owner');

// Fecha sozinha se o ator/token sumir (apagado, posse retirada, troca de cena).
watch([actor, token], ([a, tk]) => {
  if (!a && !tk) table.closeSheet(props.target);
});

const tab = ref<'sheet' | 'config' | 'history'>('sheet');
const tabs = computed(() => {
  const list: ('sheet' | 'config' | 'history')[] = ['sheet'];
  if (actor.value && level.value === 'owner') list.push('config');
  if (level.value !== 'limited') list.push('history');
  return list;
});

// ---------- Campos ----------

const fields = computed(() => table.system?.config.fields ?? []);
/** Campo visível = algum caminho dele chegou do servidor. */
function isVisible(f: FieldDef): boolean {
  const paths = f.type === 'resource' ? [`${f.key}.value`, `${f.key}.max`] : [f.key];
  return paths.some((p) => p in values.value || p in errors.value);
}
const groups = computed(() => {
  const out: { name: string; fields: FieldDef[] }[] = [];
  for (const f of fields.value) {
    if (!isVisible(f)) continue;
    let g = out.find((x) => x.name === f.group);
    if (!g) out.push((g = { name: f.group, fields: [] }));
    g.fields.push(f);
  }
  return out;
});
const partial = computed(
  () => groups.value.reduce((n, g) => n + g.fields.length, 0) < fields.value.length,
);

const error = ref('');
async function change(path: string, value: SheetValue | null): Promise<void> {
  error.value = '';
  try {
    await table.updateSheet(props.target, { [path]: value });
  } catch (err) {
    error.value = err instanceof Error ? err.message : String(err);
  }
}

function onNumber(path: string, ev: Event): void {
  const el = ev.target as HTMLInputElement;
  const n = el.valueAsNumber;
  if (Number.isFinite(n)) void change(path, n);
  else el.value = String(values.value[path] ?? '');
}

const display = (v: SheetValue | undefined) =>
  typeof v === 'boolean' ? (v ? t('game.sheet.yes') : t('game.sheet.no')) : String(v ?? '');

// ---------- Ator (nome, imagem, posse) ----------

const players = computed(() => table.members.filter((m) => m.role !== 'gm'));
const levels = Object.keys(OWNERSHIP_LEVELS) as OwnershipLevel[];
const cfg = ref({
  name: '',
  type: 'pc' as ActorType,
  defaultOwnership: 'none' as OwnershipLevel,
  ownership: {} as Record<string, OwnershipLevel | ''>,
});
watch(
  actor,
  (a) => {
    if (!a) return;
    cfg.value = {
      name: a.name,
      type: (ACTOR_TYPES as readonly string[]).includes(a.type) ? (a.type as ActorType) : 'pc',
      defaultOwnership: a.defaultOwnership ?? 'none',
      ownership: Object.fromEntries(
        players.value.map((m) => [String(m.userId), a.ownership?.[m.userId] ?? '']),
      ),
    };
  },
  { immediate: true },
);

async function saveConfig(): Promise<void> {
  const a = actor.value;
  if (!a) return;
  error.value = '';
  try {
    const patch = table.isGm
      ? {
          name: cfg.value.name,
          type: cfg.value.type,
          defaultOwnership: cfg.value.defaultOwnership,
          ownership: Object.fromEntries(
            Object.entries(cfg.value.ownership).filter(
              (e): e is [string, OwnershipLevel] => !!e[1],
            ),
          ),
        }
      : { name: cfg.value.name };
    await table.updateActor(a.id, patch);
  } catch (err) {
    error.value = err instanceof Error ? err.message : String(err);
  }
}

async function replaceImage(ev: Event): Promise<void> {
  const a = actor.value;
  const file = (ev.target as HTMLInputElement).files?.[0];
  if (!a || !file) return;
  error.value = '';
  try {
    const asset = await uploadAsset(props.campaignId, file);
    await table.updateActor(a.id, { imageAssetId: asset.id });
  } catch (err) {
    error.value = err instanceof Error ? err.message : String(err);
  }
}

// ---------- Histórico ----------

const history = ref<ChangeLogEntryDto[]>([]);
const historyDone = ref(false);
async function loadHistory(more = false): Promise<void> {
  error.value = '';
  try {
    const before = more ? history.value[history.value.length - 1]?.id : undefined;
    const page = await table.actorHistory(props.target, before);
    history.value = more ? [...history.value, ...page] : page;
    historyDone.value = page.length < 30;
  } catch (err) {
    error.value = err instanceof Error ? err.message : String(err);
  }
}
watch(tab, (x) => {
  if (x === 'history') void loadHistory();
});

function pathLabel(path: string): string {
  if (path === '@name') return t('game.sheet.metaName');
  if (path === '@type') return t('game.sheet.metaType');
  const [key, part] = path.split('.');
  const f = fields.value.find((x) => x.key === key);
  const label = f?.label ?? key ?? path;
  return part === 'max' ? `${label} (${t('game.sheet.max')})` : label;
}
const fmt = (v: SheetValue | null) => (v === null ? '—' : display(v));

// ---------- Janela arrastável ----------

const pos = ref({ x: 70 + props.offset * 28, y: 60 + props.offset * 28 });
let drag: { dx: number; dy: number } | null = null;
function startDrag(e: PointerEvent): void {
  if ((e.target as HTMLElement).closest('button')) return;
  drag = { dx: e.clientX - pos.value.x, dy: e.clientY - pos.value.y };
  (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
}
function onDrag(e: PointerEvent): void {
  if (!drag) return;
  pos.value = {
    x: Math.max(0, Math.min(window.innerWidth - 120, e.clientX - drag.dx)),
    y: Math.max(0, Math.min(window.innerHeight - 60, e.clientY - drag.dy)),
  };
}
const z = ref(nextZ());
function nextZ(): number {
  return ++zCounter;
}
</script>

<script lang="ts">
/** Janela clicada por último fica por cima. */
let zCounter = 20;
</script>

<template>
  <section
    class="sheet"
    role="dialog"
    :aria-label="title"
    :style="{ left: `${pos.x}px`, top: `${pos.y}px`, zIndex: z }"
    @pointerdown="z = nextZ()"
  >
    <header
      class="head"
      @pointerdown="startDrag"
      @pointermove="onDrag"
      @pointerup="drag = null"
      @pointercancel="drag = null"
    >
      <img v-if="imageUrl" :src="imageUrl" alt="" class="avatar" />
      <strong class="grow title">{{ title }}</strong>
      <button
        type="button"
        class="icon"
        :title="t('common.close')"
        :aria-label="t('common.close')"
        @click="table.closeSheet(target)"
      >
        ✕
      </button>
    </header>

    <nav v-if="tabs.length > 1" class="tabs" role="tablist">
      <button
        v-for="x in tabs"
        :key="x"
        type="button"
        role="tab"
        :aria-selected="tab === x"
        :class="{ active: tab === x }"
        @click="tab = x"
      >
        {{ t(`game.sheet.tabs.${x}`) }}
      </button>
    </nav>

    <div class="body">
      <p v-if="error" class="status error small" role="alert">{{ error }}</p>

      <template v-if="tab === 'sheet'">
        <p v-if="token" class="muted small">{{ t('game.sheet.unlinked') }}</p>
        <p v-if="groups.length === 0" class="muted small">
          {{ fields.length ? t('game.sheet.hidden') : t('game.sheet.noFields') }}
        </p>
        <fieldset v-for="g in groups" :key="g.name" class="group">
          <legend v-if="g.name">{{ g.name }}</legend>
          <div v-for="f in g.fields" :key="f.key" class="field" :class="`type-${f.type}`">
            <label :for="`f-${target.kind}-${target.id}-${f.key}`">
              {{ f.label }}
              <span
                v-if="errors[f.key] || errors[`${f.key}.max`]"
                class="warn"
                :title="errors[f.key] ?? errors[`${f.key}.max`]"
                >⚠</span
              >
            </label>

            <template v-if="f.type === 'resource'">
              <span class="resource">
                <input
                  :id="`f-${target.kind}-${target.id}-${f.key}`"
                  type="number"
                  :value="values[`${f.key}.value`]"
                  :disabled="!editable"
                  @change="onNumber(`${f.key}.value`, $event)"
                />
                <span class="muted">/</span>
                <input
                  type="number"
                  :value="values[`${f.key}.max`]"
                  :disabled="!editable || !!f.maxFormula"
                  :title="
                    f.maxFormula ? t('game.sheet.derived', { formula: f.maxFormula }) : undefined
                  "
                  :aria-label="`${f.label} (${t('game.sheet.max')})`"
                  @change="onNumber(`${f.key}.max`, $event)"
                />
              </span>
            </template>
            <output
              v-else-if="f.formula"
              :id="`f-${target.kind}-${target.id}-${f.key}`"
              class="derived"
              :title="t('game.sheet.derived', { formula: f.formula })"
            >
              {{ values[f.key] ?? '—' }}
            </output>
            <input
              v-else-if="f.type === 'number'"
              :id="`f-${target.kind}-${target.id}-${f.key}`"
              type="number"
              :value="values[f.key]"
              :disabled="!editable"
              @change="onNumber(f.key, $event)"
            />
            <input
              v-else-if="f.type === 'boolean'"
              :id="`f-${target.kind}-${target.id}-${f.key}`"
              type="checkbox"
              :checked="values[f.key] === true"
              :disabled="!editable"
              @change="change(f.key, ($event.target as HTMLInputElement).checked)"
            />
            <textarea
              v-else
              :id="`f-${target.kind}-${target.id}-${f.key}`"
              :value="String(values[f.key] ?? '')"
              :disabled="!editable"
              rows="3"
              maxlength="10000"
              @change="change(f.key, ($event.target as HTMLTextAreaElement).value)"
            />
          </div>
        </fieldset>
        <p v-if="groups.length && partial && !table.isGm" class="muted small">
          {{ t('game.sheet.hidden') }}
        </p>
      </template>

      <form v-else-if="tab === 'config' && actor" class="stack" @submit.prevent="saveConfig">
        <label>
          {{ t('game.actors.name') }}
          <input v-model="cfg.name" maxlength="100" required :disabled="table.readOnly" />
        </label>
        <label>
          {{ t('game.sheet.image') }}
          <input
            type="file"
            accept="image/png,image/jpeg,image/webp,image/gif"
            :disabled="table.readOnly"
            @change="replaceImage"
          />
        </label>
        <template v-if="table.isGm">
          <label>
            {{ t('game.actors.type') }}
            <select v-model="cfg.type">
              <option v-for="x in ACTOR_TYPES" :key="x" :value="x">
                {{ t(`game.actors.types.${x}`) }}
              </option>
            </select>
          </label>
          <label>
            {{ t('game.sheet.defaultOwnership') }}
            <select v-model="cfg.defaultOwnership">
              <option v-for="l in levels" :key="l" :value="l">
                {{ t(`game.actors.levels.${l}`) }}
              </option>
            </select>
          </label>
          <fieldset class="group">
            <legend>{{ t('game.sheet.ownership') }}</legend>
            <label v-for="m in players" :key="m.userId" class="owner-row">
              <span class="grow">{{ m.displayName }}</span>
              <select v-model="cfg.ownership[String(m.userId)]">
                <option value="">{{ t('game.sheet.useDefault') }}</option>
                <option v-for="l in levels" :key="l" :value="l">
                  {{ t(`game.actors.levels.${l}`) }}
                </option>
              </select>
            </label>
          </fieldset>
        </template>
        <button type="submit" :disabled="table.readOnly">{{ t('common.save') }}</button>
      </form>

      <template v-else-if="tab === 'history'">
        <p v-if="history.length === 0" class="muted small">{{ t('game.sheet.historyEmpty') }}</p>
        <ul class="list history">
          <li v-for="e in history" :key="e.id">
            <div class="muted small">
              {{ e.userName }} · {{ d(new Date(e.createdAt), 'short') }}
            </div>
            <div v-for="c in e.changes" :key="c.path" class="small">
              <strong>{{ pathLabel(c.path) }}</strong>: {{ fmt(c.from) }} → {{ fmt(c.to) }}
            </div>
          </li>
        </ul>
        <button
          v-if="!historyDone && history.length"
          type="button"
          class="secondary"
          @click="loadHistory(true)"
        >
          {{ t('game.sheet.loadMore') }}
        </button>
      </template>
    </div>
  </section>
</template>

<style scoped>
.sheet {
  position: absolute;
  width: 330px;
  max-height: calc(100% - 2rem);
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
  gap: 0.5rem;
  padding: 0.45rem 0.6rem;
  border-bottom: 1px solid var(--border);
  cursor: move;
  user-select: none;
  touch-action: none;
}
.title {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.avatar {
  width: 1.8rem;
  height: 1.8rem;
  border-radius: 50%;
  object-fit: cover;
}
.tabs {
  display: flex;
  border-bottom: 1px solid var(--border);
}
.tabs button {
  flex: 1;
  background: none;
  color: var(--muted);
  border-radius: 0;
  border-bottom: 2px solid transparent;
}
.tabs button.active {
  color: var(--fg);
  border-bottom-color: var(--accent);
}
.body {
  overflow-x: hidden;
  overflow-y: auto;
  padding: 0.6rem 0.75rem 0.8rem;
  display: grid;
  gap: 0.6rem;
}
.body .stack {
  grid-template-columns: minmax(0, 1fr);
}
.body :is(input, select, textarea) {
  box-sizing: border-box;
  max-width: 100%;
  min-width: 0;
}
.body input[type='file'] {
  width: 100%;
}
.group {
  min-width: 0;
  border: 1px solid var(--border);
  border-radius: 8px;
  padding: 0.35rem 0.6rem 0.5rem;
  display: grid;
  gap: 0.35rem;
}
legend {
  font-size: 0.85rem;
  color: var(--muted);
}
.field {
  display: grid;
  grid-template-columns: 1fr 9.5rem;
  align-items: center;
  gap: 0.5rem;
}
.field.type-text {
  grid-template-columns: 1fr;
}
.field label {
  font-size: 0.9rem;
}
.field input[type='number'] {
  width: 100%;
}
.field input[type='checkbox'] {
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
}
.warn {
  color: #d97706;
  cursor: help;
}
textarea {
  width: 100%;
  resize: vertical;
  font: inherit;
}
.owner-row select {
  width: 9rem;
}
.owner-row {
  display: flex !important;
  align-items: center;
  gap: 0.5rem;
}
.history li {
  display: grid;
  gap: 0.1rem;
  padding: 0.3rem 0;
  border-bottom: 1px solid var(--border);
}
</style>
