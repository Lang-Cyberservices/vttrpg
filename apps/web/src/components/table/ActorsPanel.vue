<script setup lang="ts">
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import type { ActorDto } from '@vttrpg/shared';
import { useLocalized } from '../../composables/localized.js';
import { uploadAsset } from '../../api/assets.js';
import { useTableStore } from '../../stores/table.js';
import SchemaEditor from './SchemaEditor.vue';

const props = defineProps<{ campaignId: number; viewCenter: () => { x: number; y: number } }>();
const { t } = useI18n();
const table = useTableStore();
const L = useLocalized();

const error = ref('');
const busy = ref(false);
const query = ref('');
const schemaOpen = ref(false);

/** Tipos que a pessoa pode criar neste sistema (jogadores: os permitidos). */
const creatableTypes = computed(() =>
  (table.system?.actorTypes ?? []).filter((x) => table.isGm || x.playerCreatable),
);
const canCreate = computed(
  () =>
    !table.readOnly &&
    table.me?.role !== 'observer' &&
    creatableTypes.value.length > 0 &&
    !table.system?.upgradeRequired,
);
const typeLabel = (type: string) => {
  const def = table.actorType(type);
  return def ? L(def.label) : type;
};
const filtered = computed(() => {
  const q = query.value.trim().toLowerCase();
  return q ? table.actors.filter((a) => a.name.toLowerCase().includes(q)) : table.actors;
});

async function run(fn: () => Promise<unknown>): Promise<void> {
  error.value = '';
  busy.value = true;
  try {
    await fn();
  } catch (err) {
    error.value = err instanceof Error ? err.message : String(err);
  } finally {
    busy.value = false;
  }
}

// ---------- Novo ator ----------
const draft = ref({ name: '', type: '' });
const draftFile = ref<File | null>(null);

function create(): Promise<void> {
  return run(async () => {
    const imageAssetId = draftFile.value
      ? (await uploadAsset(props.campaignId, draftFile.value)).id
      : null;
    const actor = await table.createActor({
      name: draft.value.name,
      type: draft.value.type || creatableTypes.value[0]?.id,
      imageAssetId,
    });
    draft.value.name = '';
    draftFile.value = null;
    table.openSheet({ kind: 'actor', id: actor.id });
  });
}

function saveSetting(key: string, value: string | number | boolean): Promise<void> {
  if (typeof value === 'number' && !Number.isFinite(value)) return Promise.resolve();
  return run(() => table.updateSystemSettings({ [key]: value }));
}

// ---------- Ações por ator ----------
function canPlace(a: ActorDto): boolean {
  if (table.readOnly || !table.scene) return false;
  if (table.isGm) return true;
  return a.myLevel === 'owner' && table.scene.id === table.campaign?.activeSceneId;
}

function place(a: ActorDto): Promise<void> {
  return run(() => table.placeActor(a.id, props.viewCenter()));
}

// ---------- Lugar à mesa (modo teatro) ----------
const mySeat = computed(
  () => table.members.find((m) => m.userId === table.me?.userId)?.seat?.actorId ?? null,
);

function sit(a: ActorDto): Promise<void> {
  return run(() => table.setSeat(mySeat.value === a.id ? null : a.id));
}

function remove(a: ActorDto): void {
  if (confirm(t('common.confirmDelete'))) void run(() => table.deleteActor(a.id));
}

const dup = ref<{
  actor: ActorDto;
  name: string;
  values: boolean;
  image: boolean;
  ownership: boolean;
} | null>(null);
function startDuplicate(a: ActorDto): void {
  dup.value = {
    actor: a,
    name: t('game.actors.copyName', { name: a.name }).slice(0, 100),
    values: true,
    image: true,
    ownership: false,
  };
}
function duplicate(): Promise<void> {
  const d = dup.value;
  if (!d) return Promise.resolve();
  return run(async () => {
    const copy = await table.duplicateActor({
      id: d.actor.id,
      name: d.name,
      include: { values: d.values, image: d.image, ownership: d.ownership },
    });
    dup.value = null;
    table.openSheet({ kind: 'actor', id: copy.id });
  });
}
</script>

<template>
  <div class="actors">
    <p v-if="error" class="status error small" role="alert">{{ error }}</p>

    <div class="row">
      <input
        v-model="query"
        class="grow"
        type="search"
        :placeholder="t('game.actors.search')"
        :aria-label="t('game.actors.search')"
      />
      <button
        v-if="table.isGm && table.system?.customizable"
        type="button"
        class="secondary"
        :disabled="table.readOnly"
        @click="schemaOpen = true"
      >
        {{ t('game.actors.editSchema') }}
      </button>
    </div>

    <p v-if="table.actors.length === 0" class="muted small">
      {{ table.isGm ? t('game.actors.empty') : t('game.actors.emptyPlayer') }}
    </p>
    <ul class="list">
      <li v-for="a in filtered" :key="a.id" class="actor">
        <button
          type="button"
          class="link grow"
          @click="table.openSheet({ kind: 'actor', id: a.id })"
        >
          <img v-if="a.imageUrl" :src="a.imageUrl" alt="" class="avatar" />
          <span v-else class="avatar placeholder">{{ a.name.slice(0, 1) }}</span>
          <span class="name">{{ a.name }}</span>
        </button>
        <span class="muted small">{{ typeLabel(a.type) }}</span>
        <span class="actions">
          <button
            v-if="canPlace(a)"
            type="button"
            class="icon"
            :title="t('game.actors.place')"
            :aria-label="t('game.actors.place')"
            :disabled="busy"
            @click="place(a)"
          >
            ⤓
          </button>
          <button
            v-if="table.me?.role === 'player' && a.myLevel === 'owner'"
            type="button"
            class="icon"
            :class="{ seated: mySeat === a.id }"
            :title="mySeat === a.id ? t('game.theater.seated') : t('game.theater.sit')"
            :aria-label="mySeat === a.id ? t('game.theater.seated') : t('game.theater.sit')"
            :aria-pressed="mySeat === a.id"
            :disabled="busy || table.readOnly"
            @click="sit(a)"
          >
            🪑
          </button>
          <button
            v-if="table.isGm"
            type="button"
            class="icon"
            :title="t('game.actors.duplicate')"
            :aria-label="t('game.actors.duplicate')"
            :disabled="busy || table.readOnly"
            @click="startDuplicate(a)"
          >
            ⧉
          </button>
          <button
            v-if="a.myLevel === 'owner'"
            type="button"
            class="icon"
            :title="t('common.delete')"
            :aria-label="t('common.delete')"
            :disabled="busy || table.readOnly"
            @click="remove(a)"
          >
            ✕
          </button>
        </span>
      </li>
    </ul>

    <form v-if="dup" class="card-lite stack" @submit.prevent="duplicate">
      <strong>{{ t('game.actors.duplicateTitle', { name: dup.actor.name }) }}</strong>
      <label>
        {{ t('game.actors.name') }}
        <input v-model="dup.name" maxlength="100" required />
      </label>
      <label class="check"
        ><input v-model="dup.values" type="checkbox" /> {{ t('game.actors.copyValues') }}</label
      >
      <label class="check"
        ><input v-model="dup.image" type="checkbox" /> {{ t('game.actors.copyImage') }}</label
      >
      <label class="check">
        <input v-model="dup.ownership" type="checkbox" /> {{ t('game.actors.copyOwnership') }}
      </label>
      <div class="row">
        <button type="submit" class="grow" :disabled="busy">
          {{ t('game.actors.duplicate') }}
        </button>
        <button type="button" class="secondary" @click="dup = null">
          {{ t('common.cancel') }}
        </button>
      </div>
    </form>

    <details v-if="canCreate" :open="table.actors.length === 0">
      <summary>{{ t('game.actors.new') }}</summary>
      <form class="stack" @submit.prevent="create">
        <label>
          {{ t('game.actors.name') }}
          <input v-model="draft.name" maxlength="100" required />
        </label>
        <label v-if="creatableTypes.length > 1">
          {{ t('game.actors.type') }}
          <select v-model="draft.type">
            <option value="">{{ L(creatableTypes[0]!.label) }}</option>
            <option v-for="x in creatableTypes.slice(1)" :key="x.id" :value="x.id">
              {{ L(x.label) }}
            </option>
          </select>
        </label>
        <label>
          {{ t('game.sheet.image') }} <span class="muted">({{ t('common.optional') }})</span>
          <input
            type="file"
            accept="image/png,image/jpeg,image/webp,image/gif"
            @change="draftFile = ($event.target as HTMLInputElement).files?.[0] ?? null"
          />
        </label>
        <button type="submit" :disabled="busy">{{ t('common.create') }}</button>
      </form>
    </details>
    <p v-if="!table.isGm && table.scene" class="muted small">{{ t('game.actors.placeHint') }}</p>

    <details v-if="table.isGm && table.system?.settingsDef.length">
      <summary>{{ t('game.system.settings') }}</summary>
      <div class="stack">
        <label v-for="def in table.system.settingsDef" :key="def.key" class="setting">
          <input
            v-if="def.type === 'boolean'"
            type="checkbox"
            :checked="table.system.settings[def.key] === true"
            :disabled="table.readOnly || busy"
            @change="saveSetting(def.key, ($event.target as HTMLInputElement).checked)"
          />
          <span class="grow">{{ L(def.label) }}</span>
          <input
            v-if="def.type === 'number'"
            type="number"
            :value="table.system.settings[def.key]"
            :disabled="table.readOnly || busy"
            @change="saveSetting(def.key, ($event.target as HTMLInputElement).valueAsNumber)"
          />
          <input
            v-else-if="def.type === 'text'"
            :value="String(table.system.settings[def.key] ?? '')"
            :disabled="table.readOnly || busy"
            @change="saveSetting(def.key, ($event.target as HTMLInputElement).value)"
          />
        </label>
      </div>
    </details>

    <SchemaEditor v-if="schemaOpen" @close="schemaOpen = false" />
  </div>
</template>

<style scoped>
.setting {
  display: flex !important;
  align-items: center;
  gap: 0.5rem;
}

.actors {
  padding: 0.5rem 0.9rem 1rem;
  display: grid;
  gap: 0.75rem;
}
.actor {
  display: flex;
  align-items: center;
  gap: 0.4rem;
}
.link {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  background: none;
  color: var(--fg);
  padding: 0.2rem 0;
  text-align: left;
  min-width: 0;
}
.name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.avatar {
  width: 1.9rem;
  height: 1.9rem;
  border-radius: 50%;
  object-fit: cover;
  flex: none;
}
.avatar.placeholder {
  display: grid;
  place-items: center;
  background: var(--accent);
  color: white;
  font-weight: 600;
}
.actions {
  display: flex;
  gap: 0.15rem;
}
.actions .icon {
  width: 1.8rem;
  height: 1.8rem;
}
.check {
  display: flex !important;
  align-items: center;
  gap: 0.5rem;
}
summary {
  cursor: pointer;
  font-weight: 600;
  margin-bottom: 0.5rem;
}
.seated {
  background: var(--accent);
  color: #fff;
}
</style>
