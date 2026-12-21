<script setup lang="ts">
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { useLocalized } from '../../composables/localized.js';
import { useContentStore } from '../../stores/content.js';

/** "Salvar no compêndio" para um ator, token não vinculado, item ou documento. */
const props = defineProps<{
  actorId?: number;
  tokenId?: number;
  itemId?: number;
  documentId?: number;
}>();
const { t } = useI18n();
const L = useLocalized();
const content = useContentStore();

const open = ref(false);
const target = ref('');
const message = ref('');
const failed = ref(false);
const targets = computed(() => content.sources.filter((s) => s.editable && s.kind !== 'pack'));

function toggle(): void {
  open.value = !open.value;
  message.value = '';
  if (!targets.value.some((s) => s.source === target.value)) {
    target.value = targets.value[0]?.source ?? '';
  }
}

async function save(): Promise<void> {
  const src = targets.value.find((s) => s.source === target.value);
  if (!src) return;
  message.value = '';
  failed.value = false;
  try {
    await content.saveEntry({
      compendiumId: Number(src.source.split(':')[1]),
      actorId: props.actorId,
      tokenId: props.tokenId,
      itemId: props.itemId,
      documentId: props.documentId,
    });
    message.value = t('game.compendium.saved', { name: L(src.name) });
    open.value = false;
  } catch (err) {
    failed.value = true;
    message.value = (err as Error).message;
  }
}
</script>

<template>
  <div class="save-to">
    <button type="button" class="secondary small" :aria-expanded="open" @click="toggle">
      📚 {{ t('game.compendium.saveTo') }}
    </button>
    <template v-if="open">
      <p v-if="!targets.length" class="muted small">{{ t('game.compendium.noTarget') }}</p>
      <form v-else class="row" @submit.prevent="save">
        <select v-model="target" class="grow" :aria-label="t('game.compendium.saveTo')">
          <option v-for="s in targets" :key="s.source" :value="s.source">
            {{ L(s.name) }} ({{
              s.kind === 'user' ? t('game.compendium.user') : t('game.compendium.campaign')
            }})
          </option>
        </select>
        <button type="submit">{{ t('common.save') }}</button>
      </form>
    </template>
    <p v-if="message" class="small" :class="failed ? 'status error' : 'muted'" role="status">
      {{ message }}
    </p>
  </div>
</template>

<style scoped>
.save-to {
  display: grid;
  gap: 0.35rem;
  justify-items: start;
}
.row {
  display: flex;
  gap: 0.4rem;
  width: 100%;
}
.row select {
  min-width: 0;
}
</style>
