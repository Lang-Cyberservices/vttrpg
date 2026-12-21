<script setup lang="ts">
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import type {
  ActionDef,
  ActorDto,
  FieldDef,
  ItemDto,
  ItemTypeView,
  SheetValue,
} from '@vttrpg/shared';
import { useLocalized } from '../../composables/localized.js';
import { ENTRY_DRAG_TYPE, useContentStore, type EntryDrag } from '../../stores/content.js';
import { useTableStore } from '../../stores/table.js';
import SaveToCompendium from './SaveToCompendium.vue';

/**
 * Inventário de um ator (RN-040..045): equipar num espaço, quantidade,
 * ações do item e campos. Num token não vinculado só dá para usar ações sem
 * gasto: os itens pertencem ao ator modelo.
 */
const props = defineProps<{ actor: ActorDto; editable: boolean; tokenId?: number }>();
const { t } = useI18n();
const L = useLocalized();
const table = useTableStore();
const content = useContentStore();

const error = ref('');
const expanded = ref<number | null>(null);
const newType = ref('');
const newName = ref('');

const types = computed(() =>
  (table.system?.itemTypes ?? []).filter(
    (x) => x.actorTypes.length === 0 || x.actorTypes.includes(props.actor.type),
  ),
);
const typeOf = (item: ItemDto) => table.system?.itemTypes.find((x) => x.id === item.type);
const slots = computed(() => table.system?.slots ?? []);
const slotLabel = (id: string) => L(slots.value.find((s) => s.id === id)?.label ?? id);
const canManage = computed(() => props.editable && !props.tokenId);
const items = computed(() =>
  [...props.actor.items].sort(
    (a, b) => Number(b.slot !== null) - Number(a.slot !== null) || a.sort - b.sort || a.id - b.id,
  ),
);

async function run(fn: () => Promise<unknown>): Promise<void> {
  error.value = '';
  try {
    await fn();
  } catch (err) {
    error.value = err instanceof Error ? err.message : String(err);
  }
}

function create(): void {
  const type = types.value.find((x) => x.id === newType.value) ?? types.value[0];
  if (!type) return;
  const name = newName.value.trim() || L(type.label);
  void run(async () => {
    await table.createItem({ actorId: props.actor.id, type: type.id, name, data: {} });
    newName.value = '';
  });
}

function onSlot(item: ItemDto, ev: Event): void {
  const v = (ev.target as HTMLSelectElement).value;
  void run(() => table.moveItem(item, v || null));
}

function onQuantity(item: ItemDto, ev: Event): void {
  const n = (ev.target as HTMLInputElement).valueAsNumber;
  if (Number.isFinite(n) && n >= 0) void run(() => table.updateItem(item, { quantity: n }));
}

function onField(item: ItemDto, f: FieldDef, ev: Event): void {
  const el = ev.target as HTMLInputElement;
  let v: SheetValue;
  if (f.type === 'boolean') v = el.checked;
  else if (f.type === 'text') v = el.value;
  else {
    if (!Number.isFinite(el.valueAsNumber)) return;
    v = el.valueAsNumber;
  }
  void run(() => table.updateItem(item, { data: { [f.key]: v } }));
}

function onName(item: ItemDto, ev: Event): void {
  const v = (ev.target as HTMLInputElement).value.trim();
  if (v && v !== item.name) void run(() => table.updateItem(item, { name: v }));
}

function use(item: ItemDto, action: ActionDef): void {
  void run(() => table.useItem(item, action.id, props.tokenId));
}

function remove(item: ItemDto): void {
  if (confirm(t('common.confirmDelete'))) void run(() => table.deleteItem(item.id));
}

// Soltar um item arrastado do compêndio (só o mestre importa, RN-082).
const dropping = ref(false);
const acceptsDrop = computed(() => canManage.value && table.isGm);
function onDragOver(ev: DragEvent): void {
  if (!acceptsDrop.value || !ev.dataTransfer?.types.includes(ENTRY_DRAG_TYPE)) return;
  ev.preventDefault();
  ev.dataTransfer.dropEffect = 'copy';
  dropping.value = true;
}
function onDrop(ev: DragEvent): void {
  dropping.value = false;
  const raw = ev.dataTransfer?.getData(ENTRY_DRAG_TYPE);
  if (!raw || !acceptsDrop.value) return;
  ev.preventDefault();
  const entry = JSON.parse(raw) as EntryDrag;
  if (entry.kind !== 'item') return;
  void run(() => content.importEntries(entry.source, [entry.key], props.actor.id));
}

/** Ações que dá para usar daqui: no token não vinculado, só as que não gastam o item. */
function actionsOf(type: ItemTypeView | undefined): ActionDef[] {
  if (!type || !props.editable) return [];
  if (!props.tokenId) return type.actions;
  return type.actions.filter((a) => !a.steps.some((s) => s.type === 'consume'));
}
</script>

<template>
  <div
    class="inventory"
    :class="{ dropping }"
    @dragover="onDragOver"
    @dragleave="dropping = false"
    @drop="onDrop"
  >
    <p v-if="error" class="status error small" role="alert">{{ error }}</p>
    <p v-if="tokenId" class="muted small">{{ t('game.items.fromTemplate') }}</p>
    <p v-if="!table.system?.itemTypes.length" class="muted small">{{ t('game.items.noTypes') }}</p>
    <p v-else-if="items.length === 0" class="muted small">{{ t('game.items.empty') }}</p>

    <ul class="items">
      <li v-for="item in items" :key="item.id" :class="{ equipped: item.slot }">
        <div class="row">
          <span class="icon" aria-hidden="true">{{ typeOf(item)?.icon ?? '•' }}</span>
          <button
            type="button"
            class="link name grow"
            :aria-expanded="expanded === item.id"
            @click="expanded = expanded === item.id ? null : item.id"
          >
            {{ item.name }}
          </button>
          <input
            v-if="typeOf(item)?.stackable"
            type="number"
            min="0"
            class="qty"
            :value="item.quantity"
            :disabled="!canManage"
            :title="t('game.items.quantity')"
            :aria-label="t('game.items.quantity')"
            @change="onQuantity(item, $event)"
          />
          <select
            v-if="typeOf(item)?.slots.length"
            class="slot"
            :value="item.slot ?? ''"
            :disabled="!canManage"
            :title="t('game.items.slot')"
            :aria-label="t('game.items.slot')"
            @change="onSlot(item, $event)"
          >
            <option value="">{{ t('game.items.backpack') }}</option>
            <option v-for="s in typeOf(item)!.slots" :key="s" :value="s">{{ slotLabel(s) }}</option>
          </select>
        </div>
        <div v-if="actionsOf(typeOf(item)).length" class="row actions">
          <button
            v-for="a in actionsOf(typeOf(item))"
            :key="a.id"
            type="button"
            class="secondary small"
            @click="use(item, a)"
          >
            {{ L(a.label) }}
          </button>
        </div>
        <div v-if="expanded === item.id" class="details">
          <label class="small">
            {{ t('game.items.name') }}
            <input
              :value="item.name"
              maxlength="100"
              :disabled="!canManage"
              @change="onName(item, $event)"
            />
          </label>
          <template v-for="f in typeOf(item)?.fields ?? []" :key="f.key">
            <label v-if="f.key in item.data" class="small" :class="{ check: f.type === 'boolean' }">
              <input
                v-if="f.type === 'boolean'"
                type="checkbox"
                :checked="item.data[f.key] === true"
                :disabled="!canManage"
                @change="onField(item, f, $event)"
              />
              {{ L(f.label) }}
              <input
                v-if="f.type === 'number'"
                type="number"
                :value="item.data[f.key]"
                :disabled="!canManage"
                @change="onField(item, f, $event)"
              />
              <input
                v-else-if="f.type === 'text'"
                :value="String(item.data[f.key] ?? '')"
                maxlength="500"
                :disabled="!canManage"
                @change="onField(item, f, $event)"
              />
            </label>
          </template>
          <SaveToCompendium v-if="canManage" :item-id="item.id" />
          <button v-if="canManage" type="button" class="danger small" @click="remove(item)">
            {{ t('game.items.delete') }}
          </button>
        </div>
      </li>
    </ul>

    <form v-if="canManage && types.length" class="new" @submit.prevent="create">
      <select v-model="newType" :aria-label="t('game.items.type')">
        <option value="" disabled>{{ t('game.items.type') }}</option>
        <option v-for="x in types" :key="x.id" :value="x.id">
          {{ x.icon ? `${x.icon} ` : '' }}{{ L(x.label) }}
        </option>
      </select>
      <input
        v-model="newName"
        maxlength="100"
        :placeholder="t('game.items.name')"
        :aria-label="t('game.items.name')"
      />
      <button type="submit" :disabled="!newType">{{ t('game.items.new') }}</button>
    </form>
  </div>
</template>

<style scoped>
.inventory.dropping {
  outline: 2px dashed var(--accent);
  outline-offset: 2px;
  border-radius: 8px;
}
.inventory {
  display: grid;
  gap: 0.5rem;
  grid-template-columns: minmax(0, 1fr);
}
.items {
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
  gap: 0.35rem;
}
.items li {
  border: 1px solid var(--border);
  border-radius: 8px;
  padding: 0.3rem 0.45rem;
  display: grid;
  gap: 0.3rem;
}
.items li.equipped {
  border-color: var(--accent);
}
.row {
  display: flex;
  align-items: center;
  gap: 0.35rem;
  min-width: 0;
}
.name {
  text-align: left;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.qty {
  width: 3.5rem;
}
.slot {
  width: 8rem;
}
.actions {
  flex-wrap: wrap;
}
.actions button {
  padding: 0.1rem 0.5rem;
  font-size: 0.8rem;
}
.details {
  display: grid;
  gap: 0.3rem;
}
.details label {
  display: grid;
  gap: 0.15rem;
}
.details label.check {
  display: flex;
  align-items: center;
  gap: 0.35rem;
}
.new {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr) auto;
  gap: 0.3rem;
}
</style>
