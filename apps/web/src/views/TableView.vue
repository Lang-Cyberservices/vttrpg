<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import {
  buildSight,
  toSightToken,
  userColor,
  WALL_PRESETS,
  WorldCache,
  type TokenDto,
} from '@vttrpg/shared';
import { visibleTokenIds } from '@vttrpg/vision';
import ActorSheet from '../components/table/ActorSheet.vue';
import ActorsPanel from '../components/table/ActorsPanel.vue';
import ChatPanel from '../components/table/ChatPanel.vue';
import CombatTracker from '../components/table/CombatTracker.vue';
import CompendiumPanel from '../components/table/CompendiumPanel.vue';
import DiceOverlay from '../components/table/DiceOverlay.vue';
import DiceTray from '../components/table/DiceTray.vue';
import DocumentWindow from '../components/table/DocumentWindow.vue';
import GridAlignPanel from '../components/table/GridAlignPanel.vue';
import JournalPanel from '../components/table/JournalPanel.vue';
import MacroBar from '../components/table/MacroBar.vue';
import MacroWindow from '../components/table/MacroWindow.vue';
import MapPanel from '../components/table/MapPanel.vue';
import ModuleFrame from '../components/table/ModuleFrame.vue';
import ModulesPanel from '../components/table/ModulesPanel.vue';
import PeoplePanel from '../components/table/PeoplePanel.vue';
import ScenesPanel from '../components/table/ScenesPanel.vue';
import SeatsBar from '../components/table/SeatsBar.vue';
import SpotlightOverlay from '../components/table/SpotlightOverlay.vue';
import TokensPanel from '../components/table/TokensPanel.vue';
import { uploadAsset } from '../api/assets.js';
import { draftFromDrag, type AlignDraft } from '../game/grid-align.js';
import { MapRenderer, type Tool } from '../game/MapRenderer.js';
import { MOOD_STYLES } from '../game/theater.js';
import type { VisionState } from '../game/VisionRenderer.js';
import { ENTRY_DRAG_TYPE, useContentStore, type EntryDrag } from '../stores/content.js';
import { useModulesStore } from '../stores/modules.js';
import { useTableStore } from '../stores/table.js';

const props = defineProps<{ id: number }>();
const { t } = useI18n();
const table = useTableStore();
const content = useContentStore();
const modules = useModulesStore();

const host = ref<HTMLDivElement | null>(null);
const tool = ref<Tool>('select');
/** Medição em curso da ferramenta de alinhar a grade ao mapa. */
const alignDraft = ref<AlignDraft | null>(null);
type CoreTab =
  | 'chat'
  | 'actors'
  | 'scenes'
  | 'map'
  | 'tokens'
  | 'journal'
  | 'compendium'
  | 'players'
  | 'modules';
/** Abas do núcleo e painéis de módulos (`mod:<módulo>:<painel>`). */
type Tab = CoreTab | `mod:${string}`;
const TAB_ICONS: Record<CoreTab, string> = {
  chat: '💬',
  actors: '👤',
  scenes: '🗺️',
  map: '🧱',
  tokens: '♟️',
  journal: '📜',
  compendium: '📚',
  players: '👥',
  modules: '🧩',
};
const tab = ref<Tab>('chat');
let renderer: MapRenderer | null = null;
const cleanups: (() => void)[] = [];

const tools = computed(() => {
  const list: { id: Tool; icon: string; label: string }[] = [
    { id: 'select', icon: '✥', label: t('game.tools.select') },
    { id: 'ruler', icon: '📏', label: t('game.tools.ruler') },
    { id: 'ping', icon: '◎', label: t('game.tools.ping') },
  ];
  // Na mesa (teatro da mente) não se mede nem se desenha: só mexer nas coisas e apontar.
  if (table.isTheater) return list.filter((x) => x.id !== 'ruler');
  if (table.isGm && table.scene?.fog.enabled) {
    list.push(
      { id: 'fogReveal', icon: '☀', label: t('game.tools.fogReveal') },
      { id: 'fogHide', icon: '☁', label: t('game.tools.fogHide') },
    );
  }
  if (table.isGm && table.scene && !table.readOnly) {
    list.push(
      { id: 'wall', icon: '🧱', label: t('game.tools.wall') },
      { id: 'light', icon: '💡', label: t('game.tools.light') },
      { id: 'gridAlign', icon: '⊞', label: t('game.tools.gridAlign') },
    );
  }
  return list;
});

const coreTabs = computed(() =>
  (
    [
      'chat',
      'actors',
      'scenes',
      'map',
      'tokens',
      'journal',
      'compendium',
      'players',
      'modules',
    ] as const
  )
    .filter((x) => (x !== 'scenes' && x !== 'map' && x !== 'modules') || table.isGm)
    // Paredes e luzes não existem na mesa.
    .filter((x) => x !== 'map' || !table.isTheater),
);
const tabs = computed<{ id: Tab; icon: string; label: string }[]>(() => [
  ...coreTabs.value.map((x) => ({ id: x, icon: TAB_ICONS[x], label: t(`game.tabs.${x}`) })),
  ...modules.panels.map((p) => ({
    id: p.key as Tab,
    icon: p.panel.icon,
    label: `${p.panel.label} (${p.module.name})`,
  })),
]);
const activePanel = computed(() => modules.panels.find((p) => p.key === tab.value) ?? null);
// O painel sumiu (módulo desativado): volta ao chat.
watch(
  () => tabs.value.map((x) => x.id),
  (ids) => {
    if (!ids.includes(tab.value)) tab.value = 'chat';
  },
);

// ---------- Visão (RN-073) ----------
const explorePrefix = (sceneId: number) => `vtt:explored:${table.me?.userId ?? 0}:${sceneId}:`;

const visionState = computed<VisionState | null>(() => {
  const sc = table.scene;
  const f = table.floor;
  if (!sc || !f || !sc.vision.enabled) return null;
  const sources = table.visionSourceTokens;
  return {
    scene: sc,
    floorId: f.id,
    walls: table.floorWalls,
    lights: table.floorLights,
    tokens: table.floorTokens,
    sources: sources ? sources.filter((x) => x.floorId === f.id) : null,
    isGm: table.isGm,
    exploreKey: sc.vision.exploration && !table.isGm ? `${explorePrefix(sc.id)}${f.id}` : null,
  };
});

const sightCache = new WorldCache(8);
/** Mestre em "ver como": tokens que aquele token não enxerga ficam apagados. */
const dimmedTokens = computed<Set<number>>(() => {
  const sc = table.scene;
  const viewAs = table.tokens.find((x) => x.id === table.viewAsTokenId);
  if (!sc || !table.isGm || !viewAs || !sc.vision.enabled) return new Set();
  const sight = buildSight(sc, table.walls, table.lights, table.tokens, sightCache);
  const toSight = (x: TokenDto) => toSightToken(sc, x);
  const seen = visibleTokenIds(
    sight,
    table.floorTokens.map(toSight),
    [toSight(viewAs)],
    new Set([viewAs.id]),
  );
  return new Set(table.floorTokens.filter((x) => !seen.has(x.id)).map((x) => x.id));
});

const viewAsName = computed(
  () => table.tokens.find((x) => x.id === table.viewAsTokenId)?.name ?? null,
);

const noticeText = computed(() =>
  table.notice === 'conflict' ? t('game.conflict') : table.notice,
);

onMounted(async () => {
  table.connect(props.id);
  renderer = await MapRenderer.create(host.value!, {
    canMove: (token) => table.canMove(token),
    onSelect: (id) => (table.selectedTokenId = id),
    onTokenMove: (token, x, y) => void table.updateToken(token.id, { x, y }),
    onTokenOpen: (token) => {
      if (token.kind === 'handout' && token.imageUrl && token.imageAssetId) {
        table.enlarge({
          imageAssetId: token.imageAssetId,
          imageUrl: token.imageUrl,
          title: token.name,
        });
      } else table.openTokenSheet(token);
    },
    barsFor: (token) => table.tokenValues(token),
    onPing: (p) => table.ping(p),
    onRuler: (points) => table.ruler(points),
    onFogRect: (op) => void table.applyFog(op).catch((e: Error) => table.flash(e.message)),
    onDoorClick: (wall) => void table.toggleDoor(wall),
    onWallsCreate: (segments) =>
      void table
        .createWalls(segments, WALL_PRESETS[table.wallPreset])
        .catch((e: Error) => table.flash(e.message)),
    onWallSelect: (id) => {
      table.selectedWallId = id;
      if (id !== null) tab.value = 'map';
    },
    onLightCreate: (p) => {
      const cell = table.scene?.gridDistance ?? 1.5;
      void table
        .createLight({
          x: p.x,
          y: p.y,
          bright: cell * 4,
          dim: cell * 8,
          color: '#ffd27f',
          alpha: 0.25,
          enabled: true,
        })
        .then(() => (tab.value = 'map'))
        .catch((e: Error) => table.flash(e.message));
    },
    onLightSelect: (id) => {
      table.selectedLightId = id;
      if (id !== null) tab.value = 'map';
    },
    onLightMove: (id, x, y) =>
      void table.updateLight(id, { x, y }).catch((e: Error) => table.flash(e.message)),
    onAlignRect: (from, to) => {
      alignDraft.value = draftFromDrag(from, to, table.scene?.gridSize ?? 70);
    },
  });
  renderer.setScene(table.scene, table.isGm, table.floor);
  renderer.setTokens(table.floorTokens);
  renderer.setActive(activeTokenId.value);
  pushGeometry();
  renderer.setVision(visionState.value);
  cleanups.push(
    table.onPing((p) => renderer?.showPing(p, p.color)),
    table.onRuler((r) => renderer?.showRemoteRuler(r.userId, r.points, userColor(r.userId))),
    table.onExplorationReset((sceneId) => renderer?.resetExploration(explorePrefix(sceneId))),
  );
  window.addEventListener('keydown', onKey);
});

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKey);
  cleanups.forEach((fn) => fn());
  renderer?.destroy();
  renderer = null;
  table.disconnect();
});

watch(
  () => [table.scene, table.isGm, table.floor] as const,
  ([scene, isGm, floor]) => renderer?.setScene(scene, isGm, floor),
  { deep: true },
);
watch(
  () => table.floorTokens,
  (tokens) => renderer?.setTokens(tokens),
  { deep: true },
);
// Barras de tokens vinculados mudam quando a ficha do ator muda.
watch(
  () => [table.actors, table.system] as const,
  () => renderer?.setTokens(table.floorTokens),
  { deep: true },
);
function pushGeometry(): void {
  renderer?.setGeometry(
    table.floorWalls,
    table.floorLights,
    table.selectedWallId,
    table.selectedLightId,
  );
}
watch(
  () => [table.floorWalls, table.floorLights, table.selectedWallId, table.selectedLightId],
  pushGeometry,
  { deep: true },
);
watch(visionState, (state) => renderer?.setVision(state), { deep: true });
watch(dimmedTokens, (ids) => renderer?.setDimmed(ids));
watch(
  () => table.scene?.id,
  () => (table.viewAsTokenId = null),
);
watch(
  () => table.selectedTokenId,
  (id) => {
    renderer?.setSelected(id);
    if (id !== null && table.isGm) tab.value = 'tokens';
  },
);
watch(tool, (value) => {
  renderer?.setTool(value);
  if (value !== 'gridAlign') alignDraft.value = null;
});
watch(alignDraft, (draft) => renderer?.setAlignPreview(draft));
// Outra cena ou andar: a medição não vale mais.
watch(
  () => [table.scene?.id, table.floor?.id],
  () => (alignDraft.value = null),
);
// Anel no token de quem está na vez (RN-061).
const activeTokenId = computed(() => {
  const c = table.combat;
  if (!c?.started) return null;
  return c.combatants.find((x) => x.id === c.activeCombatantId)?.tokenId ?? null;
});
watch(activeTokenId, (id) => renderer?.setActive(id));
watch(
  () => table.scene?.fog.enabled,
  (enabled) => {
    if (!enabled && (tool.value === 'fogReveal' || tool.value === 'fogHide')) tool.value = 'select';
  },
);
watch(
  () => table.isTheater,
  (theater) => {
    if (theater && !['select', 'ping'].includes(tool.value)) tool.value = 'select';
  },
);
watch(
  () => table.isGm,
  (gm) => {
    if (!gm && ['wall', 'light', 'gridAlign'].includes(tool.value)) tool.value = 'select';
  },
);

function onKey(e: KeyboardEvent): void {
  const target = e.target as HTMLElement | null;
  if (target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)) return;
  if (e.ctrlKey || e.metaKey) return;
  const key = e.key.toLowerCase();
  const canDraw = table.isGm && !!table.scene && !table.readOnly && !table.isTheater;
  if (key === 'v') tool.value = 'select';
  else if (key === 'r' && !table.isTheater) tool.value = 'ruler';
  else if (key === 'p') tool.value = 'ping';
  else if (key === 'w' && canDraw) tool.value = 'wall';
  else if (key === 'l' && canDraw) tool.value = 'light';
  else if (key === 'g' && canDraw) tool.value = 'gridAlign';
  // Com a ferramenta de alinhar, o painel cuida do teclado (setas, +/−, Enter, Esc).
  else if (tool.value === 'gridAlign') return;
  else if (key === 'enter' && renderer?.drawingWall) renderer.finishWall();
  else if (key === 'escape') {
    if (renderer?.drawingWall) renderer.finishWall();
    else {
      table.selectedTokenId = null;
      table.selectedWallId = null;
      table.selectedLightId = null;
    }
  } else if ((key === 'delete' || key === 'backspace') && table.isGm) {
    deleteSelection();
  }
}

function deleteSelection(): void {
  if (table.selectedWallId !== null) {
    const id = table.selectedWallId;
    void table
      .deleteWalls([id])
      .then(() => (table.selectedWallId = null))
      .catch((e: Error) => table.flash(e.message));
  } else if (table.selectedLightId !== null) {
    void table.deleteLight(table.selectedLightId).catch((e: Error) => table.flash(e.message));
  } else if (table.selectedTokenId && confirm(t('common.confirmDelete'))) {
    void table.deleteToken(table.selectedTokenId);
  }
}

function mapNaturalSize() {
  return renderer?.mapNaturalSize ?? null;
}

function pickTool(value: 'wall' | 'light' | 'gridAlign'): void {
  tool.value = value;
}

function onFloorPick(e: Event): void {
  table.setFloor(Number((e.target as HTMLSelectElement).value));
}

function addSelectedToCombat(): void {
  if (table.selectedTokenId === null) return;
  void table.addToCombat([table.selectedTokenId]).catch((e: Error) => table.flash(e.message));
}

function centerView(): void {
  renderer?.centerView();
}

const moodStyle = computed(() => {
  const mood = table.scene?.mood;
  return mood && mood !== 'none' ? { background: MOOD_STYLES[mood] } : null;
});

/** Mestre num mapa: um clique leva todos de volta à mesa. */
const canReturnToTable = computed(
  () => table.isGm && !table.readOnly && !!table.tableScene && !table.isTheater,
);
function returnToTable(): void {
  void table.returnToTable().catch((e: Error) => table.flash(e.message));
}

// Arrastar uma ficha do compêndio para o mapa (critério do M6).
const canDropEntry = computed(() => table.isGm && !!table.scene && !table.readOnly);
function onStageDragOver(ev: DragEvent): void {
  const types = ev.dataTransfer?.types ?? [];
  if (!canDropEntry.value || (!types.includes(ENTRY_DRAG_TYPE) && !types.includes('Files'))) {
    return;
  }
  ev.preventDefault();
  ev.dataTransfer!.dropEffect = 'copy';
}
function onStageDrop(ev: DragEvent): void {
  // Imagem do computador solta na mesa: vira handout.
  const files = [...(ev.dataTransfer?.files ?? [])].filter((f) => f.type.startsWith('image/'));
  if (files.length && canDropEntry.value && renderer) {
    ev.preventDefault();
    const at = renderer.clientToWorld(ev.clientX, ev.clientY);
    files.forEach((file, i) => void dropHandout(file, { x: at.x + i * 30, y: at.y + i * 30 }));
    return;
  }
  const raw = ev.dataTransfer?.getData(ENTRY_DRAG_TYPE);
  if (!raw || !canDropEntry.value || !renderer) return;
  ev.preventDefault();
  const entry = JSON.parse(raw) as EntryDrag;
  if (entry.kind !== 'actor') return;
  const at = renderer.clientToWorld(ev.clientX, ev.clientY);
  void content.placeEntry(entry.source, entry.key, at).catch((e: Error) => table.flash(e.message));
}

async function dropHandout(file: File, at: { x: number; y: number }): Promise<void> {
  try {
    const asset = await uploadAsset(props.id, file);
    await table.createHandout(asset, file.name.replace(/\.[^.]+$/, '').slice(0, 100) || '?', at);
  } catch (e) {
    table.flash(e instanceof Error ? e.message : String(e));
  }
}

function viewCenter() {
  return renderer?.viewCenter() ?? { x: 0, y: 0 };
}
</script>

<template>
  <div class="table">
    <div class="stage" @dragover="onStageDragOver" @drop="onStageDrop">
      <div ref="host" class="canvas-host" />
      <div v-if="moodStyle" class="mood" :style="moodStyle" aria-hidden="true" />
      <DiceOverlay />

      <div class="toolbar" role="toolbar">
        <RouterLink
          :to="{ name: 'campaign', params: { id } }"
          class="icon-link"
          :title="t('common.back')"
        >
          ←
        </RouterLink>
        <button
          v-for="x in tools"
          :key="x.id"
          type="button"
          class="icon"
          :class="{ active: tool === x.id }"
          :title="x.label"
          :aria-label="x.label"
          :aria-pressed="tool === x.id"
          @click="tool = x.id"
        >
          {{ x.icon }}
        </button>
        <button type="button" class="icon" :title="t('game.tools.center')" @click="centerView">
          ⌖
        </button>
        <button
          v-if="canReturnToTable"
          type="button"
          class="icon"
          :title="t('game.theater.returnToTable')"
          :aria-label="t('game.theater.returnToTable')"
          @click="returnToTable"
        >
          🎭
        </button>
        <DiceTray />
        <button
          v-if="table.isGm && table.scene && !table.readOnly"
          type="button"
          class="icon"
          :disabled="!table.selectedTokenId"
          :title="t('game.combat.addSelected')"
          :aria-label="t('game.combat.addSelected')"
          @click="addSelectedToCombat"
        >
          ⚔
        </button>
        <select
          v-if="table.scene && table.scene.floors.length > 1"
          class="floor-pick"
          :value="table.floor?.id"
          :title="t('game.floors.floor')"
          :aria-label="t('game.floors.floor')"
          @change="onFloorPick"
        >
          <option v-for="f in table.scene.floors" :key="f.id" :value="f.id">{{ f.name }}</option>
        </select>
      </div>

      <div class="banners">
        <p v-if="table.error" class="banner error">
          {{ table.error === 'removed' ? t('game.removed') : table.error }}
        </p>
        <p v-else-if="!table.connected" class="banner">
          {{ table.campaign ? t('game.disconnected') : t('game.connecting') }}
        </p>
        <p v-if="table.readOnly" class="banner">{{ t('game.archived') }}</p>
        <p v-if="table.viewingInactive" class="banner warn">{{ t('game.viewingInactive') }}</p>
        <p v-if="table.system && !table.system.available" class="banner error">
          {{ t('game.system.missing', { id: table.system.systemId }) }}
        </p>
        <p v-else-if="table.system?.upgradeRequired" class="banner warn">
          {{ t('game.system.upgradeRequired', table.system.upgradeRequired) }}
          {{ table.isGm ? t('game.system.upgradeHintGm') : '' }}
        </p>
        <p v-if="viewAsName" class="banner warn interactive">
          {{ t('game.vision.viewingAs', { name: viewAsName }) }}
          <button type="button" class="link" @click="table.viewAsTokenId = null">
            {{ t('common.close') }}
          </button>
        </p>
        <p v-if="noticeText" class="banner warn">{{ noticeText }}</p>
      </div>

      <CombatTracker />

      <GridAlignPanel
        v-if="tool === 'gridAlign' && table.isGm && table.scene"
        v-model:draft="alignDraft"
        :natural-size="mapNaturalSize"
        @close="tool = 'select'"
      />

      <ActorSheet
        v-for="(x, i) in table.openSheets"
        :key="`${x.kind}-${x.id}`"
        :target="x"
        :campaign-id="id"
        :offset="i % 8"
      />

      <DocumentWindow
        v-for="(docId, i) in content.openDocs"
        :id="docId"
        :key="`doc-${docId}`"
        :offset="i % 8"
      />

      <SeatsBar v-if="table.isTheater" />
      <MacroBar />
      <MacroWindow v-if="modules.editorOpen" />

      <SpotlightOverlay />

      <p v-if="table.campaign && !table.scene" class="empty-scene">
        {{ table.isGm ? t('game.noSceneGm') : t('game.noScene') }}
      </p>
    </div>

    <aside class="sidebar">
      <header class="sidebar-head">
        <strong class="grow">{{ table.campaign?.name }}</strong>
        <span v-if="table.me" class="muted small">{{ t(`roles.${table.me.role}`) }}</span>
      </header>
      <nav class="tabs" role="tablist">
        <button
          v-for="x in tabs"
          :key="x.id"
          type="button"
          role="tab"
          :aria-selected="tab === x.id"
          :class="{ active: tab === x.id }"
          :title="x.label"
          :aria-label="x.label"
          @click="tab = x.id"
        >
          <span aria-hidden="true">{{ x.icon }}</span>
        </button>
      </nav>
      <h2 class="panel-title">{{ tabs.find((x) => x.id === tab)?.label }}</h2>
      <div class="panel">
        <ChatPanel v-show="tab === 'chat'" />
        <ActorsPanel v-if="tab === 'actors'" :campaign-id="id" :view-center="viewCenter" />
        <ScenesPanel v-if="tab === 'scenes' && table.isGm" :campaign-id="id" @tool="pickTool" />
        <MapPanel v-if="tab === 'map' && table.isGm" @tool="pickTool" />
        <TokensPanel v-if="tab === 'tokens'" :campaign-id="id" :view-center="viewCenter" />
        <JournalPanel v-if="tab === 'journal'" />
        <CompendiumPanel v-show="tab === 'compendium'" :view-center="viewCenter" />
        <PeoplePanel v-if="tab === 'players'" />
        <ModulesPanel v-if="tab === 'modules' && table.isGm" />
        <ModuleFrame
          v-if="activePanel"
          :key="activePanel.key"
          :module="activePanel.module"
          :panel="activePanel.panel"
        />
      </div>
    </aside>
  </div>
</template>

<style scoped>
.table {
  display: flex;
  height: 100vh;
}
.stage {
  position: relative;
  flex: 1;
  min-width: 0;
  background: #0e0d12;
}
.canvas-host {
  position: absolute;
  inset: 0;
}
/* Clima da cena: tom por cima do mapa, sem bloquear o mouse. */
.mood {
  position: absolute;
  inset: 0;
  pointer-events: none;
  transition: background 0.8s ease;
}
.toolbar {
  position: absolute;
  top: 0.75rem;
  left: 0.75rem;
  display: flex;
  flex-direction: column;
  gap: 0.25rem;
  padding: 0.35rem;
  border-radius: 10px;
  background: color-mix(in srgb, var(--card) 92%, transparent);
  border: 1px solid var(--border);
}
.toolbar .icon {
  width: 2.25rem;
  height: 2.25rem;
  font-size: 1.05rem;
}
.floor-pick {
  width: 2.25rem;
  padding: 0.1rem;
  font-size: 0.75rem;
}
.floor-pick:focus,
.floor-pick:hover {
  width: auto;
}
.banner.interactive {
  pointer-events: auto;
}
.banner .link {
  background: none;
  border: none;
  color: var(--accent);
  padding: 0 0 0 0.5rem;
  cursor: pointer;
}
.icon-link {
  display: grid;
  place-items: center;
  width: 2.25rem;
  height: 2.25rem;
  text-decoration: none;
  color: var(--fg);
}
.banners {
  position: absolute;
  top: 0.75rem;
  left: 50%;
  transform: translateX(-50%);
  display: grid;
  gap: 0.35rem;
  pointer-events: none;
}
.banner {
  margin: 0;
  padding: 0.35rem 0.9rem;
  border-radius: 999px;
  background: var(--card);
  border: 1px solid var(--border);
  font-size: 0.9rem;
  text-align: center;
}
.banner.warn {
  border-color: #d97706;
}
.banner.error {
  border-color: var(--error);
  color: var(--error);
}
.empty-scene {
  position: absolute;
  inset: 0;
  display: grid;
  place-items: center;
  margin: 0;
  color: #9a96a8;
  pointer-events: none;
}
.sidebar {
  width: 360px;
  display: flex;
  flex-direction: column;
  border-left: 1px solid var(--border);
  background: var(--card);
}
.sidebar-head {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  padding: 0.6rem 0.9rem;
  border-bottom: 1px solid var(--border);
}
.tabs {
  display: flex;
  border-bottom: 1px solid var(--border);
}
.panel-title {
  margin: 0;
  padding: 0.45rem 0.9rem 0;
  font-size: 0.95rem;
}
.tabs button {
  flex: 1;
  min-width: 0;
  padding: 0.4rem 0.1rem;
  font-size: 1.05rem;
  overflow: hidden;
  text-overflow: ellipsis;
  background: none;
  color: var(--muted);
  border-radius: 0;
  border-bottom: 2px solid transparent;
}
.tabs button.active {
  color: var(--fg);
  border-bottom-color: var(--accent);
}
.panel {
  flex: 1;
  min-height: 0;
  overflow: auto;
  display: flex;
  flex-direction: column;
}
@media (max-width: 800px) {
  .table {
    flex-direction: column;
  }
  .sidebar {
    width: 100%;
    height: 45vh;
    border-left: none;
    border-top: 1px solid var(--border);
  }
}
</style>
