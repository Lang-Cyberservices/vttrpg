<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import type { ActorDto, SourceStatusDto } from '@vttrpg/shared';
import { useLocalized } from '../../composables/localized.js';
import { useContentStore } from '../../stores/content.js';
import { useTableStore } from '../../stores/table.js';

/** Aviso de atualização disponível na origem do ator (RN-083; só o mestre). */
const props = defineProps<{ actor: ActorDto }>();
const { t } = useI18n();
const L = useLocalized();
const table = useTableStore();
const content = useContentStore();
const status = ref<SourceStatusDto | null>(null);
const error = ref('');
const info = ref('');

async function check(): Promise<void> {
  if (!props.actor.source) {
    status.value = null;
    return;
  }
  try {
    status.value = await content.sourceStatus(props.actor.id);
  } catch (err) {
    error.value = (err as Error).message;
  }
}
// Reconfere quando o ator muda ou quando um compêndio é alterado.
watch(() => [props.actor.version, props.actor.source?.hash, content.changedSource], check, {
  immediate: true,
});

function fieldLabel(path: string): string {
  if (path === '@items') return t('game.compendium.itemsField');
  if (path === '@name') return t('game.compendium.nameField');
  const [key, part] = path.split('.');
  const f = table.actorType(props.actor.type)?.fields.find((x) => x.key === key);
  const label = f ? L(f.label) : path;
  return part === 'max' ? `${label} (${t('game.sheet.max')})` : label;
}
const changed = computed(() => (status.value?.changed ?? []).map(fieldLabel).join(', '));

async function update(): Promise<void> {
  if (!confirm(t('game.compendium.updateConfirm'))) return;
  error.value = '';
  try {
    await content.updateFromSource(props.actor.id, props.actor.version);
    info.value = t('game.compendium.updated');
  } catch (err) {
    error.value = (err as Error).message;
  }
}
</script>

<template>
  <div v-if="actor.source" class="source small">
    <p class="muted">{{ t('game.compendium.fromSource', { label: actor.source.label }) }}</p>
    <template v-if="status?.updateAvailable">
      <p>{{ t('game.compendium.updateAvailable', { label: actor.source.label }) }}</p>
      <p v-if="changed" class="muted">
        {{ t('game.compendium.updateFields', { fields: changed }) }}
      </p>
      <button type="button" class="small" :disabled="table.readOnly" @click="update">
        {{ t('game.compendium.update') }}
      </button>
    </template>
    <p v-else-if="status && !status.available" class="muted">
      {{ t('game.compendium.sourceGone', { label: actor.source.label }) }}
    </p>
    <p v-if="info" class="muted" role="status">{{ info }}</p>
    <p v-if="error" class="status error" role="alert">{{ error }}</p>
  </div>
</template>

<style scoped>
.source {
  border: 1px solid var(--border);
  border-left: 3px solid var(--accent);
  border-radius: 8px;
  padding: 0.3rem 0.6rem;
  display: grid;
  gap: 0.25rem;
  justify-items: start;
}
.source p {
  margin: 0;
}
</style>
