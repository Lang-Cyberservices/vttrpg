<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import type { DocumentNoteDto, LinkTarget } from '@vttrpg/shared';
import { useContentStore } from '../../stores/content.js';
import { useTableStore } from '../../stores/table.js';

/** Notas do diário que citam um ator, token ou cena (RN-092). */
const props = defineProps<{ type: LinkTarget; id: number; name: string }>();
const { t } = useI18n();
const table = useTableStore();
const content = useContentStore();
const notes = ref<DocumentNoteDto[]>([]);
const error = ref('');
const canWrite = computed(() => !table.readOnly && table.me?.role !== 'observer');

async function load(): Promise<void> {
  try {
    notes.value = await content.notes(props.type, props.id);
  } catch (err) {
    error.value = (err as Error).message;
  }
}
watch(() => [props.type, props.id, content.documentsStamp], load, { immediate: true });

async function createNote(): Promise<void> {
  error.value = '';
  try {
    const label = props.name.replace(/[[\]]/g, '');
    const doc = await content.createDocument({
      title: props.name.slice(0, 150),
      content: `[${label}](vtt:${props.type}/${props.id})\n\n`,
    });
    content.openDocument(doc.id);
  } catch (err) {
    error.value = (err as Error).message;
  }
}
</script>

<template>
  <fieldset class="notes">
    <legend>{{ t('game.journal.notes') }}</legend>
    <p v-if="error" class="status error small">{{ error }}</p>
    <ul v-if="notes.length" class="list">
      <li v-for="n in notes" :key="n.id">
        <button type="button" class="link" @click="content.openDocument(n.id)">
          {{ n.kind === 'session' ? '🗓' : '📜' }} {{ n.title }}
        </button>
      </li>
    </ul>
    <button v-if="canWrite" type="button" class="secondary small" @click="createNote">
      ＋ {{ t('game.journal.newNote') }}
    </button>
  </fieldset>
</template>

<style scoped>
.notes {
  border: 1px solid var(--border);
  border-radius: 8px;
  padding: 0.35rem 0.6rem 0.5rem;
  display: grid;
  gap: 0.3rem;
  justify-items: start;
  min-width: 0;
}
legend {
  font-size: 0.85rem;
  color: var(--muted);
}
.list {
  margin: 0;
  width: 100%;
}
.link {
  background: none;
  border: none;
  color: var(--accent);
  padding: 0.1rem 0;
  text-align: left;
  cursor: pointer;
}
</style>
