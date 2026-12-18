<script setup lang="ts">
import { ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { uploadAsset } from '../../api/assets.js';
import { useTableStore } from '../../stores/table.js';

const props = defineProps<{ campaignId: number }>();
const { t } = useI18n();
const table = useTableStore();

const error = ref('');
const busy = ref(false);

// ---------- Nova cena ----------
const newName = ref('');
const newGrid = ref(70);
const newFile = ref<File | null>(null);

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
    await table.createScene({ name: newName.value, mapAssetId, gridSize: newGrid.value, ...size });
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

async function replaceMap(e: Event): Promise<void> {
  const file = (e.target as HTMLInputElement).files?.[0];
  if (!file) return;
  busy.value = true;
  await run(async () => {
    const asset = await uploadAsset(props.campaignId, file);
    await table.updateScene({
      mapAssetId: asset.id,
      ...(asset.width && asset.height
        ? { width: clampSize(asset.width), height: clampSize(asset.height) }
        : {}),
    });
  });
  busy.value = false;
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
        <label>
          {{ t('game.scenes.name') }}
          <input v-model="newName" maxlength="120" required />
        </label>
        <label>
          {{ t('game.scenes.map') }} <span class="muted">({{ t('common.optional') }})</span>
          <input
            type="file"
            accept="image/png,image/jpeg,image/webp,image/gif"
            @change="newFile = ($event.target as HTMLInputElement).files?.[0] ?? null"
          />
        </label>
        <label>
          {{ t('game.scenes.gridSize') }}
          <input v-model.number="newGrid" type="number" min="10" max="500" />
        </label>
        <button type="submit" :disabled="busy || table.readOnly">
          {{ busy ? t('game.scenes.uploading') : t('common.create') }}
        </button>
      </form>
    </details>

    <template v-if="table.scene">
      <details open>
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

      <details>
        <summary>{{ table.scene.name }}</summary>
        <form class="stack" @submit.prevent="saveScene">
          <label>
            {{ t('game.scenes.name') }}
            <input v-model="form.name" maxlength="120" required />
          </label>
          <label>
            {{ t('game.scenes.map') }}
            <input
              type="file"
              accept="image/png,image/jpeg,image/webp,image/gif"
              :disabled="busy"
              @change="replaceMap"
            />
          </label>
          <div class="grid-2">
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
          <label class="check">
            <input v-model="form.showGrid" type="checkbox" />
            {{ t('game.scenes.showGrid') }}
          </label>
          <button type="submit" :disabled="table.readOnly">{{ t('common.save') }}</button>
        </form>
      </details>
    </template>
  </div>
</template>

<style scoped>
.scenes {
  padding: 0.5rem 0.9rem 1rem;
  display: grid;
  gap: 0.75rem;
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
  grid-template-columns: 1fr 1fr;
  gap: 0.5rem;
}
input[type='color'] {
  padding: 0.1rem;
  height: 2.1rem;
}
</style>
