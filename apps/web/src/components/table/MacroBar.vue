<script setup lang="ts">
import { onBeforeUnmount, onMounted } from 'vue';
import { useI18n } from 'vue-i18n';
import { MACRO_DRAG_TYPE, useModulesStore } from '../../stores/modules.js';
import { useTableStore } from '../../stores/table.js';

const { t } = useI18n();
const table = useTableStore();
const modules = useModulesStore();

async function run(slot: number): Promise<void> {
  const id = modules.slots[slot];
  if (!id) {
    modules.openEditor(null);
    return;
  }
  try {
    const res = await modules.runMacro(id);
    if (res.logs.length) table.flash(res.logs.join(' · '));
  } catch (err) {
    table.flash(err instanceof Error ? err.message : String(err));
  }
}

function onDrop(slot: number, ev: DragEvent): void {
  const id = Number(ev.dataTransfer?.getData(MACRO_DRAG_TYPE));
  if (id) void modules.setSlot(slot, id).catch((err: unknown) => table.flash(String(err)));
}

function clear(slot: number): void {
  if (modules.slots[slot]) void modules.setSlot(slot, null);
}

// Atalhos 1..0 do teclado (fora de campos de texto).
function onKey(ev: KeyboardEvent): void {
  if (ev.ctrlKey || ev.metaKey || ev.altKey) return;
  const el = ev.target as HTMLElement | null;
  if (el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName))) return;
  if (!/^[0-9]$/.test(ev.key)) return;
  const slot = ev.key === '0' ? 9 : Number(ev.key) - 1;
  if (modules.slots[slot]) {
    ev.preventDefault();
    void run(slot);
  }
}
onMounted(() => window.addEventListener('keydown', onKey));
onBeforeUnmount(() => window.removeEventListener('keydown', onKey));
</script>

<template>
  <nav
    v-if="table.campaign && table.me?.role !== 'observer'"
    class="macrobar"
    :aria-label="t('game.macros.bar')"
  >
    <button
      v-for="(id, i) in modules.slots"
      :key="i"
      type="button"
      class="slot"
      :class="{ empty: !id }"
      :title="
        id
          ? `${modules.macrosById.get(id)?.name ?? '?'} (${(i + 1) % 10})`
          : t('game.macros.emptySlot')
      "
      :disabled="table.readOnly"
      @click="run(i)"
      @contextmenu.prevent="clear(i)"
      @dragover.prevent
      @drop.prevent="onDrop(i, $event)"
    >
      <span class="key">{{ (i + 1) % 10 }}</span>
      <span v-if="id" class="ico" aria-hidden="true">{{
        modules.macrosById.get(id)?.icon ?? '?'
      }}</span>
    </button>
    <button
      type="button"
      class="slot open"
      :title="t('game.macros.open')"
      :aria-label="t('game.macros.open')"
      @click="modules.openEditor(null)"
    >
      📜
    </button>
  </nav>
</template>

<style scoped>
.macrobar {
  position: absolute;
  left: 50%;
  bottom: 0.8rem;
  transform: translateX(-50%);
  display: flex;
  gap: 0.25rem;
  padding: 0.3rem;
  background: rgb(20 18 28 / 0.85);
  border: 1px solid var(--border);
  border-radius: 10px;
  z-index: 5;
}
.slot {
  position: relative;
  width: 2.4rem;
  height: 2.4rem;
  padding: 0;
  background: var(--card);
  color: var(--fg);
  border: 1px solid var(--border);
  font-size: 1.2rem;
}
.slot.empty {
  opacity: 0.55;
}
.slot.open {
  margin-left: 0.3rem;
}
.key {
  position: absolute;
  top: 1px;
  left: 3px;
  font-size: 0.6rem;
  color: var(--muted);
}
</style>
