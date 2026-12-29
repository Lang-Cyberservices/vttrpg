<script setup lang="ts">
import { ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import {
  AMBIENTS,
  MAX_FLOORS,
  SCENE_MOODS,
  TABLE_BACKGROUNDS,
  type FloorDto,
  type SceneKind,
  type SceneMood,
  type SceneVision,
  type TableBackground,
} from '@vttrpg/shared';
import { uploadAsset } from '../../api/assets.js';
import { TABLE_BACKGROUND_URLS } from '../../game/theater.js';
import { useTableStore } from '../../stores/table.js';
import LinkedNotes from './LinkedNotes.vue';

const props = defineProps<{ campaignId: number }>();
defineEmits<{ tool: [tool: 'gridAlign'] }>();
const { t } = useI18n();
const table = useTableStore();

const error = ref('');
const busy = ref(false);

// ---------- Nova cena ----------
const newKind = ref<SceneKind>('theater');
const newName = ref('');
const newGrid = ref(70);
const newFile = ref<File | null>(null);
const newBackground = ref<TableBackground>('wood');

async function createScene(): Promise<void> {
  error.value = '';
  busy.value = true;
  try {
    let mapAssetId: number | null = null;
    let size: { width?: number; height?: number } = {};
    if (newFile.value) {
      const asset = await uploadAsset(props.campaignId, newFile.value);
      mapAssetId = asset.id;
      // A cena assume o tamanho da imagem (limitado ao que o servidor aceita).
      if (asset.width && asset.height) {
        size = { width: clampSize(asset.width), height: clampSize(asset.height) };
      }
    }
    const kind = newKind.value;
    await table.createScene(
      kind === 'theater'
        ? { kind, name: newName.value, mapAssetId }
        : { kind, name: newName.value, mapAssetId, gridSize: newGrid.value, ...size },
    );
    // A mesa nasce com madeira; outro fundo escolhido vale já.
    if (kind === 'theater' && !mapAssetId && newBackground.value !== 'wood') {
      await table.updateScene({ background: newBackground.value });
    }
    newName.value = '';
    newFile.value = null;
  } catch (err) {
    error.value = err instanceof Error ? err.message : String(err);
  } finally {
    busy.value = false;
  }
}

const clampSize = (n: number) => Math.min(20_000, Math.max(100, Math.round(n)));

// ---------- Cena atual ----------
const form = ref({
  name: '',
  gridSize: 70,
  gridDistance: 1.5,
  gridUnits: 'm',
  gridColor: '#000000',
  showGrid: true,
  backgroundColor: '#1f1d24',
  width: 2100,
  height: 1400,
});

watch(
  () => table.scene,
  (scene) => {
    if (!scene) return;
    form.value = {
      name: scene.name,
      gridSize: scene.gridSize,
      gridDistance: scene.gridDistance,
      gridUnits: scene.gridUnits,
      gridColor: scene.gridColor,
      showGrid: scene.gridType !== 'none',
      backgroundColor: scene.backgroundColor,
      width: scene.width,
      height: scene.height,
    };
  },
  { immediate: true },
);

async function run(fn: () => Promise<unknown>): Promise<void> {
  error.value = '';
  try {
    await fn();
  } catch (err) {
    error.value = err instanceof Error ? err.message : String(err);
  }
}

function saveScene(): Promise<void> {
  const f = form.value;
  // A mesa só tem nome: tamanho e grade são fixos.
  if (table.isTheater) return run(() => table.updateScene({ name: f.name }));
  return run(() =>
    table.updateScene({
      name: f.name,
      gridSize: f.gridSize,
      gridDistance: f.gridDistance,
      gridUnits: f.gridUnits,
      gridColor: f.gridColor,
      gridType: f.showGrid ? 'square' : 'none',
      backgroundColor: f.backgroundColor,
      width: f.width,
      height: f.height,
    }),
  );
}

// ---------- Visão e movimento (RN-073, RN-076) ----------
function setVision(patch: Partial<SceneVision>): Promise<void> {
  const current = table.scene!.vision;
  return run(() => table.updateScene({ vision: { ...current, ...patch } }));
}

function resetExploration(): void {
  if (confirm(t('game.vision.resetConfirm'))) void run(() => table.resetExploration());
}

// ---------- Andares (RN-074) ----------
const newFloor = ref('');

function addFloor(): Promise<void> {
  const name =
    newFloor.value.trim() || t('game.floors.defaultName', { n: table.scene!.floors.length + 1 });
  return run(async () => {
    await table.createFloor(name);
    newFloor.value = '';
  });
}

function renameFloor(f: FloorDto, name: string): void {
  if (name.trim() && name !== f.name)
    void run(() => table.updateFloor(f.id, { name: name.trim() }));
}

function moveFloor(index: number, delta: number): Promise<void> {
  const floors = table.scene!.floors;
  const a = floors[index];
  const b = floors[index + delta];
  if (!a || !b) return Promise.resolve();
  return run(async () => {
    await table.updateFloor(a.id, { sort: b.sort === a.sort ? a.sort + delta : b.sort });
    await table.updateFloor(b.id, { sort: a.sort });
  });
}

function removeFloor(f: FloorDto): void {
  if (confirm(t('game.floors.confirmDelete', { name: f.name }))) {
    void run(() => table.deleteFloor(f.id));
  }
}

async function replaceMap(f: FloorDto, e: Event): Promise<void> {
  const input = e.target as HTMLInputElement;
  const file = input.files?.[0];
  if (!file) return;
  busy.value = true;
  await run(async () => {
    const asset = await uploadAsset(props.campaignId, file);
    await table.updateFloor(f.id, { mapAssetId: asset.id });
    // O primeiro andar define o tamanho da cena.
    if (f.id === table.scene?.floors[0]?.id && asset.width && asset.height) {
      await table.updateScene({ width: clampSize(asset.width), height: clampSize(asset.height) });
    }
  });
  input.value = '';
  busy.value = false;
}

// ---------- Mesa (modo teatro) ----------
/** Fundo pronto; tira a imagem própria do andar, que teria precedência. */
function pickBackground(bg: TableBackground): Promise<void> {
  const floor = table.scene?.floors[0];
  return run(async () => {
    if (floor?.mapAssetId) await table.updateFloor(floor.id, { mapAssetId: null });
    await table.updateScene({ background: bg });
  });
}

async function customBackground(e: Event): Promise<void> {
  const input = e.target as HTMLInputElement;
  const file = input.files?.[0];
  const floor = table.scene?.floors[0];
  if (!file || !floor) return;
  busy.value = true;
  await run(async () => {
    const asset = await uploadAsset(props.campaignId, file);
    await table.updateFloor(floor.id, { mapAssetId: asset.id });
  });
  input.value = '';
  busy.value = false;
}

function setMood(mood: SceneMood): Promise<void> {
  return run(() => table.updateScene({ mood }));
}

function removeScene(id: number): void {
  if (confirm(t('common.confirmDelete'))) void run(() => table.deleteScene(id));
}
</script>

<template>
  <div class="scenes">
    <p v-if="error" class="status error small" role="alert">{{ error }}</p>

    <ul class="list">
      <li
        v-for="s in table.scenes"
        :key="s.id"
        class="row"
        :class="{ current: s.id === table.scene?.id }"
      >
        <span class="grow">
          <span :title="t(`game.theater.kinds.${s.kind}`)" aria-hidden="true">{{
            s.kind === 'theater' ? '🎭' : '🗺️'
          }}</span>
          {{ s.name }}
          <span v-if="s.id === table.campaign?.activeSceneId" class="tag">{{
            t('game.scenes.active')
          }}</span>
        </span>
        <button
          v-if="s.id !== table.scene?.id"
          type="button"
          class="secondary small-btn"
          @click="run(() => table.loadScene(s.id))"
        >
          {{ t('game.scenes.view') }}
        </button>
        <button
          v-if="s.id !== table.campaign?.activeSceneId"
          type="button"
          class="small-btn"
          :disabled="table.readOnly"
          @click="run(() => table.activateScene(s.id))"
        >
          {{ t('game.scenes.activate') }}
        </button>
        <button
          type="button"
          class="danger small-btn"
          :aria-label="t('common.delete')"
          :disabled="table.readOnly"
          @click="removeScene(s.id)"
        >
          ✕
        </button>
      </li>
    </ul>

    <details :open="table.scenes.length === 0">
      <summary>{{ t('game.scenes.new') }}</summary>
      <form class="stack" @submit.prevent="createScene">
        <fieldset class="kinds">
          <legend>{{ t('game.theater.kind') }}</legend>
          <label v-for="k in ['theater', 'map'] as const" :key="k" class="check">
            <input v-model="newKind" type="radio" name="scene-kind" :value="k" />
            <span>
              {{ k === 'theater' ? '🎭' : '🗺️' }} {{ t(`game.theater.kinds.${k}`) }}
              <span class="muted small">- {{ t(`game.theater.kindHints.${k}`) }}</span>
            </span>
          </label>
        </fieldset>
        <label>
          {{ t('game.scenes.name') }}
          <input v-model="newName" maxlength="120" required />
        </label>
        <label v-if="newKind === 'theater'">
          {{ t('game.theater.background') }}
          <select v-model="newBackground" :disabled="!!newFile">
            <option v-for="bg in TABLE_BACKGROUNDS" :key="bg" :value="bg">
              {{ t(`game.theater.backgrounds.${bg}`) }}
            </option>
          </select>
        </label>
        <label>
          {{ newKind === 'theater' ? t('game.theater.ownImage') : t('game.scenes.map') }}
          <span class="muted">({{ t('common.optional') }})</span>
          <input
            type="file"
            accept="image/png,image/jpeg,image/webp,image/gif"
            @change="newFile = ($event.target as HTMLInputElement).files?.[0] ?? null"
          />
        </label>
        <label v-if="newKind === 'map'">
          {{ t('game.scenes.gridSize') }}
          <input v-model.number="newGrid" type="number" min="10" max="500" />
        </label>
        <button type="submit" :disabled="busy || table.readOnly">
          {{ busy ? t('game.scenes.uploading') : t('common.create') }}
        </button>
      </form>
    </details>

    <template v-if="table.scene">
      <details v-if="table.isTheater" open>
        <summary>🎭 {{ t('game.theater.title') }}</summary>
        <div class="stack">
          <p class="muted small">{{ t('game.theater.hint') }}</p>
          <div class="backgrounds" role="radiogroup" :aria-label="t('game.theater.background')">
            <button
              v-for="bg in TABLE_BACKGROUNDS"
              :key="bg"
              type="button"
              role="radio"
              class="bg"
              :class="{
                current: !table.scene.floors[0]?.mapAssetId && table.scene.background === bg,
              }"
              :aria-checked="!table.scene.floors[0]?.mapAssetId && table.scene.background === bg"
              :disabled="table.readOnly"
              @click="pickBackground(bg)"
            >
              <img :src="TABLE_BACKGROUND_URLS[bg]" alt="" />
              <span>{{ t(`game.theater.backgrounds.${bg}`) }}</span>
            </button>
          </div>
          <label class="small">
            {{ t('game.theater.ownImage') }}
            <input
              type="file"
              accept="image/png,image/jpeg,image/webp,image/gif"
              :disabled="busy || table.readOnly"
              @change="customBackground"
            />
          </label>
          <label class="check">
            <input
              type="checkbox"
              :checked="table.scene.movement === 'locked'"
              :disabled="table.readOnly"
              @change="
                run(() =>
                  table.updateScene({
                    movement: ($event.target as HTMLInputElement).checked ? 'locked' : 'free',
                  }),
                )
              "
            />
            {{ t('game.theater.lockMovement') }}
          </label>
        </div>
      </details>

      <details open>
        <summary>{{ t('game.theater.mood') }}</summary>
        <div class="stack">
          <div class="moods" role="radiogroup" :aria-label="t('game.theater.mood')">
            <button
              v-for="m in SCENE_MOODS"
              :key="m"
              type="button"
              role="radio"
              class="secondary small-btn"
              :class="{ active: table.scene.mood === m }"
              :aria-checked="table.scene.mood === m"
              :disabled="table.readOnly"
              @click="setMood(m)"
            >
              {{ t(`game.theater.moods.${m}`) }}
            </button>
          </div>
          <button
            v-if="table.scene.spotlight"
            type="button"
            class="secondary"
            :disabled="table.readOnly"
            @click="run(() => table.showToAll(null))"
          >
            {{ t('game.theater.closeForAll') }} — {{ table.scene.spotlight.title || '🖼️' }}
          </button>
        </div>
      </details>

      <details v-if="!table.isTheater" open>
        <summary>{{ t('game.scenes.fog') }}</summary>
        <div class="stack">
          <label class="check">
            <input
              type="checkbox"
              :checked="table.scene.fog.enabled"
              :disabled="table.readOnly"
              @change="run(() => table.setFog(($event.target as HTMLInputElement).checked))"
            />
            {{ t('game.scenes.fogEnabled') }}
          </label>
          <div class="row">
            <button
              type="button"
              class="secondary grow"
              :disabled="table.readOnly"
              @click="run(() => table.setFog(true, 'covered'))"
            >
              {{ t('game.scenes.fogCover') }}
            </button>
            <button
              type="button"
              class="secondary grow"
              :disabled="table.readOnly"
              @click="run(() => table.setFog(true, 'revealed'))"
            >
              {{ t('game.scenes.fogRevealAll') }}
            </button>
          </div>
        </div>
      </details>

      <details v-if="!table.isTheater" open>
        <summary>{{ t('game.vision.title') }}</summary>
        <div class="stack">
          <label class="check">
            <input
              type="checkbox"
              :checked="table.scene.vision.enabled"
              :disabled="table.readOnly"
              @change="setVision({ enabled: ($event.target as HTMLInputElement).checked })"
            />
            {{ t('game.vision.enabled') }}
          </label>
          <label>
            {{ t('game.vision.ambient') }}
            <select
              :value="table.scene.vision.ambient"
              :disabled="table.readOnly"
              @change="
                setVision({
                  ambient: ($event.target as HTMLSelectElement).value as SceneVision['ambient'],
                })
              "
            >
              <option v-for="a in AMBIENTS" :key="a" :value="a">
                {{ t(`game.vision.ambients.${a}`) }}
              </option>
            </select>
          </label>
          <label class="check">
            <input
              type="checkbox"
              :checked="table.scene.vision.exploration"
              :disabled="table.readOnly"
              @change="setVision({ exploration: ($event.target as HTMLInputElement).checked })"
            />
            {{ t('game.vision.exploration') }}
          </label>
          <label class="check">
            <input
              type="checkbox"
              :checked="table.scene.movement === 'locked'"
              :disabled="table.readOnly"
              @change="
                run(() =>
                  table.updateScene({
                    movement: ($event.target as HTMLInputElement).checked ? 'locked' : 'free',
                  }),
                )
              "
            />
            {{ t('game.vision.lockMovement') }}
          </label>
          <button
            type="button"
            class="secondary"
            :disabled="table.readOnly || !table.scene.vision.exploration"
            @click="resetExploration"
          >
            {{ t('game.vision.resetExploration') }}
          </button>
          <p class="muted small">{{ t('game.vision.hint') }}</p>
        </div>
      </details>

      <details v-if="!table.isTheater" open>
        <summary>{{ t('game.floors.title') }}</summary>
        <ul class="list floors">
          <li
            v-for="(f, i) in table.scene.floors"
            :key="f.id"
            class="floor"
            :class="{ current: f.id === table.floor?.id }"
          >
            <div class="row">
              <input
                class="grow"
                :value="f.name"
                maxlength="60"
                :aria-label="t('game.floors.name')"
                :disabled="table.readOnly"
                @change="renameFloor(f, ($event.target as HTMLInputElement).value)"
              />
              <button
                v-if="f.id !== table.floor?.id"
                type="button"
                class="secondary small-btn"
                @click="table.setFloor(f.id)"
              >
                {{ t('game.scenes.view') }}
              </button>
              <button
                type="button"
                class="secondary small-btn"
                :aria-label="t('game.floors.up')"
                :disabled="i === 0 || table.readOnly"
                @click="moveFloor(i, -1)"
              >
                ↑
              </button>
              <button
                type="button"
                class="secondary small-btn"
                :aria-label="t('game.floors.down')"
                :disabled="i === table.scene.floors.length - 1 || table.readOnly"
                @click="moveFloor(i, 1)"
              >
                ↓
              </button>
              <button
                type="button"
                class="danger small-btn"
                :aria-label="t('common.delete')"
                :disabled="table.scene.floors.length <= 1 || table.readOnly"
                @click="removeFloor(f)"
              >
                ✕
              </button>
            </div>
            <label class="small">
              {{ t('game.floors.map') }}
              <input
                type="file"
                accept="image/png,image/jpeg,image/webp,image/gif"
                :disabled="busy || table.readOnly"
                @change="replaceMap(f, $event)"
              />
            </label>
          </li>
        </ul>
        <form v-if="table.scene.floors.length < MAX_FLOORS" class="row" @submit.prevent="addFloor">
          <input
            v-model="newFloor"
            class="grow"
            maxlength="60"
            :placeholder="t('game.floors.newPlaceholder')"
          />
          <button type="submit" :disabled="table.readOnly">{{ t('game.floors.add') }}</button>
        </form>
      </details>

      <details>
        <summary>{{ table.scene.name }}</summary>
        <form class="stack" @submit.prevent="saveScene">
          <label>
            {{ t('game.scenes.name') }}
            <input v-model="form.name" maxlength="120" required />
          </label>
          <div v-if="!table.isTheater" class="grid-2">
            <label>
              {{ t('game.scenes.width') }}
              <input v-model.number="form.width" type="number" min="100" max="20000" />
            </label>
            <label>
              {{ t('game.scenes.height') }}
              <input v-model.number="form.height" type="number" min="100" max="20000" />
            </label>
            <label>
              {{ t('game.scenes.gridSize') }}
              <input v-model.number="form.gridSize" type="number" min="10" max="500" />
            </label>
            <label>
              {{ t('game.scenes.gridDistance') }}
              <input v-model.number="form.gridDistance" type="number" min="0.1" step="0.1" />
            </label>
            <label>
              {{ t('game.scenes.gridUnits') }}
              <input v-model="form.gridUnits" maxlength="16" />
            </label>
            <label>
              {{ t('game.scenes.gridColor') }}
              <input v-model="form.gridColor" type="color" />
            </label>
          </div>
          <label v-if="!table.isTheater" class="check">
            <input v-model="form.showGrid" type="checkbox" />
            {{ t('game.scenes.showGrid') }}
          </label>
          <button
            v-if="!table.isTheater"
            type="button"
            class="secondary"
            :disabled="table.readOnly"
            :title="t('game.tools.gridAlign')"
            @click="$emit('tool', 'gridAlign')"
          >
            ⊞ {{ t('game.scenes.alignGrid') }}
          </button>
          <button type="submit" :disabled="table.readOnly">{{ t('common.save') }}</button>
        </form>
      </details>
      <LinkedNotes :id="table.scene.id" type="scene" :name="table.scene.name" />
    </template>
  </div>
</template>

<style scoped>
.scenes {
  padding: 0.5rem 0.9rem 1rem;
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 0.75rem;
}
/* Sem largura própria: o campo ocupa só o que sobra na linha. */
.floor .row input {
  width: 0;
  min-width: 0;
}
input[type='file'] {
  max-width: 100%;
}
.current {
  font-weight: 600;
}
.tag {
  font-size: 0.7rem;
  padding: 0 0.35rem;
  border-radius: 4px;
  background: var(--accent);
  color: #fff;
  margin-left: 0.25rem;
}
.small-btn {
  padding: 0.2rem 0.5rem;
  font-size: 0.8rem;
}
summary {
  cursor: pointer;
  font-weight: 600;
  margin-bottom: 0.5rem;
}
.check {
  display: flex !important;
  align-items: center;
  gap: 0.5rem;
}
.grid-2 {
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 0.5rem;
}
/* Campos sem largura intrínseca: ocupam a coluna e encolhem com a barra. */
.grid-2 input,
.grid-2 select {
  width: 100%;
  min-width: 0;
}
.floors {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 0.5rem;
}
.floor {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 0.25rem;
  padding: 0.4rem;
  border: 1px solid var(--border);
  border-radius: 6px;
}
.floor.current {
  border-color: var(--accent);
}
/* Campos de arquivo têm largura intrínseca: sem isto, alargam a coluna. */
.stack {
  grid-template-columns: minmax(0, 1fr);
}
.stack > label {
  min-width: 0;
  grid-template-columns: minmax(0, 1fr);
}
.kinds {
  border: 1px solid var(--border);
  border-radius: 8px;
  padding: 0.35rem 0.6rem;
  display: grid;
  gap: 0.25rem;
}
.kinds legend {
  font-size: 0.85rem;
}
.backgrounds {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 0.4rem;
}
.bg {
  display: grid;
  gap: 0.2rem;
  padding: 0.25rem;
  border: 2px solid var(--border);
  border-radius: 8px;
  background: none;
  color: var(--fg);
  font-size: 0.8rem;
}
.bg img {
  width: 100%;
  aspect-ratio: 16 / 9;
  object-fit: cover;
  border-radius: 4px;
}
.bg.current {
  border-color: var(--accent);
  font-weight: 600;
}
.moods {
  display: flex;
  flex-wrap: wrap;
  gap: 0.3rem;
}
.moods .active {
  background: var(--accent);
  color: #fff;
}
input[type='color'] {
  padding: 0.1rem;
  height: 2.1rem;
}
</style>
