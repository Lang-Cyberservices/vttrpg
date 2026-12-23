<script setup lang="ts">
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import {
  DOOR_STATES,
  WALL_PRESETS,
  wallPresetOf,
  type DoorState,
  type LightDto,
  type WallPreset,
} from '@vttrpg/shared';
import { useTableStore } from '../../stores/table.js';

defineEmits<{ tool: [tool: 'wall' | 'light'] }>();
const { t } = useI18n();
const table = useTableStore();
const error = ref('');

const presets = Object.keys(WALL_PRESETS) as WallPreset[];
const units = computed(() => table.scene?.gridUnits ?? '');
const wall = computed(() => table.selectedWall);
const light = computed(() => table.selectedLight);

async function run(fn: () => Promise<unknown>): Promise<void> {
  error.value = '';
  try {
    await fn();
  } catch (err) {
    error.value = err instanceof Error ? err.message : String(err);
  }
}

function setWallPreset(preset: WallPreset): Promise<void> {
  const w = wall.value!;
  const kind = WALL_PRESETS[preset];
  const doorState: DoorState = kind.door === 'none' ? 'closed' : w.doorState;
  return run(() => table.updateWall(w.id, { ...kind, doorState }));
}

function deleteWall(): Promise<void> {
  const w = wall.value!;
  return run(async () => {
    await table.deleteWalls([w.id]);
    table.selectedWallId = null;
  });
}

function clearWalls(): void {
  if (confirm(t('game.map.clearWallsConfirm', { floor: table.floor?.name ?? '' }))) {
    void run(() => table.clearFloorWalls());
  }
}

function patchLight(patch: Partial<LightDto>): Promise<void> {
  const l = light.value!;
  return run(() => table.updateLight(l.id, patch));
}

function numberOf(e: Event): number {
  return Number((e.target as HTMLInputElement).value);
}
</script>

<template>
  <div class="map-panel">
    <p v-if="error" class="status error small" role="alert">{{ error }}</p>
    <p v-if="!table.scene" class="muted small">{{ t('game.noSceneGm') }}</p>

    <template v-else>
      <section class="stack">
        <h3>{{ t('game.map.walls') }}</h3>
        <label>
          {{ t('game.map.preset') }}
          <select v-model="table.wallPreset">
            <option v-for="p in presets" :key="p" :value="p">
              {{ t(`game.map.presets.${p}`) }}
            </option>
          </select>
        </label>
        <button type="button" class="secondary" @click="$emit('tool', 'wall')">
          🧱 {{ t('game.tools.wall') }}
        </button>
        <p class="muted small">{{ t('game.map.wallHint') }}</p>

        <div v-if="wall" class="card-lite stack">
          <strong>{{ t('game.map.selectedWall') }}</strong>
          <label>
            {{ t('game.map.kind') }}
            <select
              :value="wallPresetOf(wall) ?? ''"
              :disabled="table.readOnly"
              @change="setWallPreset(($event.target as HTMLSelectElement).value as WallPreset)"
            >
              <option v-if="!wallPresetOf(wall)" value="">{{ t('game.map.custom') }}</option>
              <option v-for="p in presets" :key="p" :value="p">
                {{ t(`game.map.presets.${p}`) }}
              </option>
            </select>
          </label>
          <label v-if="wall.door !== 'none'">
            {{ t('game.map.doorState') }}
            <select
              :value="wall.doorState"
              :disabled="table.readOnly"
              @change="
                run(() =>
                  table.updateWall(wall!.id, {
                    doorState: ($event.target as HTMLSelectElement).value as DoorState,
                  }),
                )
              "
            >
              <option v-for="s in DOOR_STATES" :key="s" :value="s">
                {{ t(`game.map.doorStates.${s}`) }}
              </option>
            </select>
          </label>
          <button type="button" class="danger" :disabled="table.readOnly" @click="deleteWall">
            {{ t('common.delete') }}
          </button>
        </div>

        <button
          type="button"
          class="danger"
          :disabled="table.readOnly || table.floorWalls.length === 0"
          @click="clearWalls"
        >
          {{ t('game.map.clearWalls', { n: table.floorWalls.length }) }}
        </button>
      </section>

      <section class="stack">
        <h3>{{ t('game.map.lights') }}</h3>
        <button type="button" class="secondary" @click="$emit('tool', 'light')">
          💡 {{ t('game.tools.light') }}
        </button>
        <p class="muted small">{{ t('game.map.lightHint') }}</p>

        <div v-if="light" class="card-lite stack">
          <strong>{{ t('game.map.selectedLight') }}</strong>
          <label class="check">
            <input
              type="checkbox"
              :checked="light.enabled"
              :disabled="table.readOnly"
              @change="patchLight({ enabled: ($event.target as HTMLInputElement).checked })"
            />
            {{ t('game.map.lightOn') }}
          </label>
          <div class="grid-2">
            <label>
              {{ t('game.vision.bright', { units }) }}
              <input
                type="number"
                min="0"
                step="0.5"
                :value="light.bright"
                :disabled="table.readOnly"
                @change="patchLight({ bright: numberOf($event) })"
              />
            </label>
            <label>
              {{ t('game.vision.dim', { units }) }}
              <input
                type="number"
                min="0"
                step="0.5"
                :value="light.dim"
                :disabled="table.readOnly"
                @change="patchLight({ dim: numberOf($event) })"
              />
            </label>
            <label>
              {{ t('game.vision.color') }}
              <input
                type="color"
                :value="light.color"
                :disabled="table.readOnly"
                @change="patchLight({ color: ($event.target as HTMLInputElement).value })"
              />
            </label>
            <label>
              {{ t('game.map.intensity') }}
              <input
                type="range"
                min="0"
                max="1"
                step="0.05"
                :value="light.alpha"
                :disabled="table.readOnly"
                @change="patchLight({ alpha: numberOf($event) })"
              />
            </label>
          </div>
          <button
            type="button"
            class="danger"
            :disabled="table.readOnly"
            @click="run(() => table.deleteLight(light!.id))"
          >
            {{ t('common.delete') }}
          </button>
        </div>
      </section>
    </template>
  </div>
</template>

<style scoped>
.map-panel {
  padding: 0.5rem 0.9rem 1rem;
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 1rem;
}
button {
  white-space: normal;
}
h3 {
  margin: 0;
  font-size: 1rem;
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
input[type='color'] {
  padding: 0.1rem;
  height: 2.1rem;
}
</style>
