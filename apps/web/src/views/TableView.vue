<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { userColor } from '@vttrpg/shared';
import ActorSheet from '../components/table/ActorSheet.vue';
import ActorsPanel from '../components/table/ActorsPanel.vue';
import ChatPanel from '../components/table/ChatPanel.vue';
import PeoplePanel from '../components/table/PeoplePanel.vue';
import ScenesPanel from '../components/table/ScenesPanel.vue';
import TokensPanel from '../components/table/TokensPanel.vue';
import { MapRenderer, type Tool } from '../game/MapRenderer.js';
import { useTableStore } from '../stores/table.js';

const props = defineProps<{ id: number }>();
const { t } = useI18n();
const table = useTableStore();

const host = ref<HTMLDivElement | null>(null);
const tool = ref<Tool>('select');
const tab = ref<'chat' | 'actors' | 'scenes' | 'tokens' | 'players'>('chat');
let renderer: MapRenderer | null = null;
const cleanups: (() => void)[] = [];

const tools = computed(() => {
  const list: { id: Tool; icon: string; label: string }[] = [
    { id: 'select', icon: '✥', label: t('game.tools.select') },
    { id: 'ruler', icon: '📏', label: t('game.tools.ruler') },
    { id: 'ping', icon: '◎', label: t('game.tools.ping') },
  ];
  if (table.isGm && table.scene?.fog.enabled) {
    list.push(
      { id: 'fogReveal', icon: '☀', label: t('game.tools.fogReveal') },
      { id: 'fogHide', icon: '☁', label: t('game.tools.fogHide') },
    );
  }
  return list;
});

const tabs = computed(() =>
  (['chat', 'actors', 'scenes', 'tokens', 'players'] as const).filter(
    (x) => x !== 'scenes' || table.isGm,
  ),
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
    onTokenOpen: (token) => table.openTokenSheet(token),
    barsFor: (token) => table.tokenValues(token),
    onPing: (p) => table.ping(p),
    onRuler: (points) => table.ruler(points),
    onFogRect: (op) => void table.applyFog(op).catch((e: Error) => table.flash(e.message)),
  });
  renderer.setScene(table.scene, table.isGm);
  renderer.setTokens(table.tokens);
  cleanups.push(
    table.onPing((p) => renderer?.showPing(p, p.color)),
    table.onRuler((r) => renderer?.showRemoteRuler(r.userId, r.points, userColor(r.userId))),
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
  () => [table.scene, table.isGm] as const,
  ([scene, isGm]) => renderer?.setScene(scene, isGm),
  { deep: true },
);
watch(
  () => table.tokens,
  (tokens) => renderer?.setTokens(tokens),
  { deep: true },
);
// Barras de tokens vinculados mudam quando a ficha do ator muda.
watch(
  () => [table.actors, table.system] as const,
  () => renderer?.setTokens(table.tokens),
  { deep: true },
);
watch(
  () => table.selectedTokenId,
  (id) => {
    renderer?.setSelected(id);
    if (id !== null && table.isGm) tab.value = 'tokens';
  },
);
watch(tool, (value) => renderer?.setTool(value));
watch(
  () => table.scene?.fog.enabled,
  (enabled) => {
    if (!enabled && (tool.value === 'fogReveal' || tool.value === 'fogHide')) tool.value = 'select';
  },
);

function onKey(e: KeyboardEvent): void {
  const target = e.target as HTMLElement | null;
  if (target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)) return;
  if (e.ctrlKey || e.metaKey) return;
  const key = e.key.toLowerCase();
  if (key === 'v') tool.value = 'select';
  else if (key === 'r') tool.value = 'ruler';
  else if (key === 'p') tool.value = 'ping';
  else if (key === 'escape') table.selectedTokenId = null;
  else if ((key === 'delete' || key === 'backspace') && table.isGm && table.selectedTokenId) {
    if (confirm(t('common.confirmDelete'))) void table.deleteToken(table.selectedTokenId);
  }
}

function centerView(): void {
  renderer?.centerView();
}

function viewCenter() {
  return renderer?.viewCenter() ?? { x: 0, y: 0 };
}
</script>

<template>
  <div class="table">
    <div class="stage">
      <div ref="host" class="canvas-host" />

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
        <p v-if="noticeText" class="banner warn">{{ noticeText }}</p>
      </div>

      <ActorSheet
        v-for="(x, i) in table.openSheets"
        :key="`${x.kind}-${x.id}`"
        :target="x"
        :campaign-id="id"
        :offset="i % 8"
      />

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
          :key="x"
          type="button"
          role="tab"
          :aria-selected="tab === x"
          :class="{ active: tab === x }"
          @click="tab = x"
        >
          {{ t(`game.tabs.${x}`) }}
        </button>
      </nav>
      <div class="panel">
        <ChatPanel v-show="tab === 'chat'" />
        <ActorsPanel v-if="tab === 'actors'" :campaign-id="id" :view-center="viewCenter" />
        <ScenesPanel v-if="tab === 'scenes' && table.isGm" :campaign-id="id" />
        <TokensPanel v-if="tab === 'tokens'" :campaign-id="id" :view-center="viewCenter" />
        <PeoplePanel v-if="tab === 'players'" />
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
