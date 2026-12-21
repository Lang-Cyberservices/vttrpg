<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import {
  OWNERSHIP_LEVELS,
  type ActionDef,
  type ChangeLogEntryDto,
  type FieldDef,
  type OwnershipLevel,
  type SheetValue,
} from '@vttrpg/shared';
import { uploadAsset } from '../../api/assets.js';
import { useLocalized } from '../../composables/localized.js';
import { useTableStore, type SheetTarget } from '../../stores/table.js';
import SheetField from './SheetField.vue';
import EffectsPanel from './EffectsPanel.vue';
import InventoryPanel from './InventoryPanel.vue';

const props = defineProps<{ target: SheetTarget; campaignId: number; offset: number }>();
const { t, d } = useI18n();
const table = useTableStore();
const L = useLocalized();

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
const base = computed(() => actor.value?.base ?? token.value?.sheet?.base ?? {});
const modifiers = computed(() => actor.value?.modifiers ?? token.value?.sheet?.modifiers ?? {});
/** Ator dono dos itens (o do token, se não vinculado). */
const itemOwner = computed(
  () =>
    actor.value ?? (token.value?.actorId ? table.actorsById.get(token.value.actorId) : undefined),
);
const effectList = computed(() => actor.value?.effects ?? token.value?.effects ?? []);
const level = computed<OwnershipLevel>(() =>
  actor.value ? actor.value.myLevel : table.actorLevelOf(token.value?.actorId ?? null),
);
const editable = computed(() => !table.readOnly && level.value === 'owner');

// Fecha sozinha se o ator/token sumir (apagado, posse retirada, troca de cena).
watch([actor, token], ([a, tk]) => {
  if (!a && !tk) table.closeSheet(props.target);
});

const tab = ref<'sheet' | 'inventory' | 'config' | 'history'>('sheet');
const tabs = computed(() => {
  const list: ('sheet' | 'inventory' | 'config' | 'history')[] = ['sheet'];
  const seesItems = table.isGm || level.value === 'observer' || level.value === 'owner';
  if (itemOwner.value && seesItems && table.system?.itemTypes.length) list.push('inventory');
  if (actor.value && level.value === 'owner') list.push('config');
  if (level.value !== 'limited') list.push('history');
  return list;
});

// ---------- Campos ----------

/** Tipo de ator no sistema da campanha (o token usa o do ator dele). */
const typeDef = computed(() =>
  actor.value
    ? table.actorType(actor.value.type)
    : token.value && table.tokenActorType(token.value),
);
const fields = computed(() => typeDef.value?.fields ?? []);
const fieldMap = computed(() => new Map(fields.value.map((f) => [f.key, f])));
const actionMap = computed(
  () => new Map((typeDef.value?.actions ?? []).map((a) => [a.id, a] as const)),
);
const idBase = computed(() => `f-${props.target.kind}-${props.target.id}`);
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

// ---------- Layout declarado pelo sistema ----------

type Cell =
  | {
      kind: 'field';
      key: string;
      field: FieldDef;
      sub?: FieldDef;
      toggle?: FieldDef;
      roll?: ActionDef;
    }
  | { kind: 'action'; key: string; action: ActionDef };

const layout = computed(() => typeDef.value?.sheet ?? null);
const sheetTab = ref('');
const layoutTabs = computed(() =>
  (layout.value?.tabs ?? [])
    .map((tab) => ({
      id: tab.id,
      label: L(tab.label),
      groups: tab.groups
        .map((g) => ({
          label: g.label ? L(g.label) : '',
          columns: g.columns,
          cells: g.entries.map(toCell).filter((c): c is Cell => c !== null),
        }))
        .filter((g) => g.cells.length > 0),
    }))
    .filter((tab) => tab.groups.length > 0),
);
const currentTab = computed(
  () => layoutTabs.value.find((x) => x.id === sheetTab.value) ?? layoutTabs.value[0],
);

function toCell(
  e: NonNullable<typeof layout.value>['tabs'][number]['groups'][number]['entries'][number],
): Cell | null {
  if (typeof e !== 'string' && 'action' in e) {
    const action = actionMap.value.get(e.action);
    // Ações são de quem é dono; os outros nem veem os botões.
    return action && editable.value ? { kind: 'action', key: `a-${e.action}`, action } : null;
  }
  const entry = typeof e === 'string' ? { field: e } : e;
  const field = fieldMap.value.get(entry.field);
  if (!field || !isVisible(field)) return null;
  return {
    kind: 'field',
    key: field.key,
    field,
    sub: entry.sub ? fieldMap.value.get(entry.sub) : undefined,
    toggle: entry.toggle ? fieldMap.value.get(entry.toggle) : undefined,
    roll: entry.roll ? actionMap.value.get(entry.roll) : undefined,
  };
}

/** Ações do tipo que não aparecem no layout (sistemas sem layout ou extras). */
const looseActions = computed(() => {
  if (!editable.value) return [];
  const used = new Set<string>();
  for (const tab of layout.value?.tabs ?? []) {
    for (const g of tab.groups) {
      for (const e of g.entries) {
        if (typeof e === 'string') continue;
        if ('action' in e) used.add(e.action);
        else if (e.roll) used.add(e.roll);
      }
    }
  }
  return (typeDef.value?.actions ?? []).filter((a) => !used.has(a.id));
});

async function runAction(action: ActionDef): Promise<void> {
  error.value = '';
  try {
    await table.runAction(props.target, action.id);
  } catch (err) {
    error.value = err instanceof Error ? err.message : String(err);
  }
}

const error = ref('');
async function change(path: string, value: SheetValue | null): Promise<void> {
  error.value = '';
  try {
    await table.updateSheet(props.target, { [path]: value });
  } catch (err) {
    error.value = err instanceof Error ? err.message : String(err);
  }
}

const display = (v: SheetValue | undefined) =>
  typeof v === 'boolean' ? (v ? t('game.sheet.yes') : t('game.sheet.no')) : String(v ?? '');

// ---------- Ator (nome, imagem, posse) ----------

const players = computed(() => table.members.filter((m) => m.role !== 'gm'));
const levels = Object.keys(OWNERSHIP_LEVELS) as OwnershipLevel[];
const typeOptions = computed(() => table.system?.actorTypes ?? []);
const cfg = ref({
  name: '',
  type: '',
  defaultOwnership: 'none' as OwnershipLevel,
  ownership: {} as Record<string, OwnershipLevel | ''>,
});
watch(
  actor,
  (a) => {
    if (!a) return;
    cfg.value = {
      name: a.name,
      type: a.type,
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
  if (path === '@effect') return t('game.effects.title');
  if (path === '@item') return t('game.sheet.tabs.inventory');
  if (path.startsWith('@item:')) return `${path.slice(6)} (${t('game.items.quantity')})`;
  if (path.startsWith('@equip:')) return `${path.slice(7)} (${t('game.items.slot')})`;
  const [key, part] = path.split('.');
  const f = fields.value.find((x) => x.key === key);
  const label = f ? L(f.label) : (key ?? path);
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
    :class="{ wide: !!layout }"
    role="dialog"
    :aria-label="title"
    :style="{
      left: `${pos.x}px`,
      top: `${pos.y}px`,
      maxHeight: `calc(100% - ${pos.y + 16}px)`,
      zIndex: z,
    }"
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
        <p v-if="!typeDef" class="muted small">{{ t('game.sheet.unknownType') }}</p>

        <template v-else-if="layout">
          <nav v-if="layoutTabs.length > 1" class="subtabs" role="tablist">
            <button
              v-for="x in layoutTabs"
              :key="x.id"
              type="button"
              role="tab"
              :aria-selected="currentTab?.id === x.id"
              :class="{ active: currentTab?.id === x.id }"
              @click="sheetTab = x.id"
            >
              {{ x.label }}
            </button>
          </nav>
          <p v-if="!currentTab" class="muted small">{{ t('game.sheet.hidden') }}</p>
          <fieldset v-for="(g, gi) in currentTab?.groups ?? []" :key="gi" class="group">
            <legend v-if="g.label">{{ g.label }}</legend>
            <div
              class="cells"
              :style="{ gridTemplateColumns: `repeat(${g.columns}, minmax(0, 1fr))` }"
            >
              <template v-for="c in g.cells" :key="c.key">
                <SheetField
                  v-if="c.kind === 'field'"
                  :field="c.field"
                  :sub="c.sub"
                  :toggle="c.toggle"
                  :roll-label="c.roll ? L(c.roll.label) : undefined"
                  :can-roll="editable"
                  :stacked="g.columns > 1"
                  :values="values"
                  :errors="errors"
                  :base="base"
                  :modifiers="modifiers"
                  :editable="editable"
                  :id-base="idBase"
                  @change="change"
                  @roll="c.roll && runAction(c.roll)"
                />
                <button v-else type="button" class="secondary action" @click="runAction(c.action)">
                  {{ L(c.action.label) }}
                </button>
              </template>
            </div>
          </fieldset>
        </template>

        <template v-else>
          <p v-if="groups.length === 0" class="muted small">
            {{ fields.length ? t('game.sheet.hidden') : t('game.sheet.noFields') }}
          </p>
          <fieldset v-for="g in groups" :key="g.name" class="group">
            <legend v-if="g.name">{{ g.name }}</legend>
            <SheetField
              v-for="f in g.fields"
              :key="f.key"
              :field="f"
              :values="values"
              :errors="errors"
              :base="base"
              :modifiers="modifiers"
              :editable="editable"
              :id-base="idBase"
              @change="change"
            />
          </fieldset>
        </template>

        <div v-if="looseActions.length" class="actions">
          <button
            v-for="a in looseActions"
            :key="a.id"
            type="button"
            class="secondary action"
            @click="runAction(a)"
          >
            {{ L(a.label) }}
          </button>
        </div>
        <p v-if="partial && !table.isGm && (groups.length || layout)" class="muted small">
          {{ t('game.sheet.hidden') }}
        </p>
        <EffectsPanel v-if="typeDef" :target="target" :effects="effectList" :editable="editable" />
      </template>

      <InventoryPanel
        v-else-if="tab === 'inventory' && itemOwner"
        :actor="itemOwner"
        :editable="editable"
        :token-id="token?.id"
      />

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
              <option v-for="x in typeOptions" :key="x.id" :value="x.id">
                {{ L(x.label) }}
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
.sheet.wide {
  width: 420px;
}
.subtabs {
  display: flex;
  flex-wrap: wrap;
  gap: 0.25rem;
}
.subtabs button {
  padding: 0.2rem 0.6rem;
  font-size: 0.85rem;
  background: none;
  color: var(--muted);
  border: 1px solid var(--border);
  border-radius: 999px;
}
.subtabs button.active {
  color: var(--fg);
  border-color: var(--accent);
}
.cells {
  display: grid;
  gap: 0.35rem 0.6rem;
}
.actions {
  display: flex;
  flex-wrap: wrap;
  gap: 0.35rem;
}
.action {
  font-size: 0.85rem;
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
