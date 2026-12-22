<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import type { ActiveModuleDto, ModulePanel } from '@vttrpg/shared';
import { connectBridge } from '../../modules/bridge.js';
import { useModulesStore } from '../../stores/modules.js';
import { useTableStore } from '../../stores/table.js';

const props = defineProps<{ module: ActiveModuleDto; panel: ModulePanel }>();
const { t, locale } = useI18n();
const table = useTableStore();
const modules = useModulesStore();
const frame = ref<HTMLIFrameElement | null>(null);
let bridge: ReturnType<typeof connectBridge> | null = null;

const src = `/api/modules/${props.module.id}/files/${props.panel.entry}`;
const dark = window.matchMedia('(prefers-color-scheme: dark)');

onMounted(() => {
  bridge = connectBridge(frame.value!, props.module, props.panel, {
    request: (event, payload) => table.request(event, payload),
    onEvent: (fn) => modules.onPanelEvent(fn),
    context: () => ({
      userId: table.me?.userId ?? 0,
      role: table.me?.role ?? 'observer',
      campaignId: table.campaign?.id ?? 0,
      sceneId: table.scene?.id ?? null,
      selectedTokenIds: table.selectedTokenId ? [table.selectedTokenId] : [],
      locale: String(locale.value),
      theme: dark.matches ? 'dark' : 'light',
    }),
  });
});
watch(
  () => [table.selectedTokenId, table.scene?.id, table.me?.role, locale.value],
  () => bridge?.sendContext(),
);
onBeforeUnmount(() => bridge?.dispose());
</script>

<template>
  <div class="module-frame">
    <iframe
      ref="frame"
      :src="src"
      :title="t('game.modules.panelTitle', { name: module.name, panel: panel.label })"
      sandbox="allow-scripts"
      referrerpolicy="no-referrer"
      loading="lazy"
    />
    <p class="muted small credit">{{ module.name }} · {{ module.version }}</p>
  </div>
</template>

<style scoped>
.module-frame {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 300px;
}
iframe {
  flex: 1;
  width: 100%;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: transparent;
  color-scheme: normal;
}
.credit {
  margin: 0.3rem 0 0;
}
</style>
