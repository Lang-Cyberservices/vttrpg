<script setup lang="ts">
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import type { DocumentSummaryDto } from '@vttrpg/shared';
import { useContentStore } from '../../stores/content.js';
import { useTableStore } from '../../stores/table.js';

const { t } = useI18n();
const table = useTableStore();
const content = useContentStore();
const error = ref('');
const q = ref('');

const folders = computed(() => {
  const term = q.value.trim().toLowerCase();
  const out: { name: string; docs: DocumentSummaryDto[] }[] = [];
  for (const d of content.documents) {
    if (term && !d.title.toLowerCase().includes(term)) continue;
    let g = out.find((x) => x.name === d.folder);
    if (!g) out.push((g = { name: d.folder, docs: [] }));
    g.docs.push(d);
  }
  return out.sort((a, b) =>
    a.name === '' ? -1 : b.name === '' ? 1 : a.name.localeCompare(b.name),
  );
});

const canWrite = computed(() => !table.readOnly && table.me?.role !== 'observer');
const today = () => new Date().toISOString().slice(0, 10);

async function create(kind: 'page' | 'session'): Promise<void> {
  error.value = '';
  try {
    const session =
      kind === 'session'
        ? {
            date: today(),
            participants: table.members.filter((m) => m.online).map((m) => m.displayName),
            events: '',
            rewards: '',
            pending: '',
          }
        : null;
    const doc = await content.createDocument({
      kind,
      title:
        kind === 'session'
          ? t('game.journal.sessionTitle', { date: today() })
          : t('game.journal.pageTitle'),
      folder: kind === 'session' ? t('game.journal.sessionsFolder') : '',
      session,
      visibility: kind === 'session' ? 'all' : 'gm',
    });
    content.openDocument(doc.id);
  } catch (err) {
    error.value = (err as Error).message;
  }
}

function badge(d: DocumentSummaryDto): string {
  if (d.visibility === 'gm') return '🔒';
  if (d.visibility === 'users') return '👥';
  return '';
}
</script>

<template>
  <div class="journal">
    <div v-if="canWrite" class="row">
      <button type="button" class="grow" @click="create('page')">
        ＋ {{ t('game.journal.newPage') }}
      </button>
      <button v-if="table.isGm" type="button" class="secondary" @click="create('session')">
        🗓 {{ t('game.journal.newSession') }}
      </button>
    </div>
    <input
      v-if="content.documents.length > 8"
      v-model="q"
      type="search"
      maxlength="100"
      :placeholder="t('game.compendium.search')"
      :aria-label="t('game.compendium.search')"
    />
    <p v-if="error" class="status error small" role="alert">{{ error }}</p>
    <p v-if="!content.documents.length" class="muted small">{{ t('game.journal.empty') }}</p>
    <section v-for="g in folders" :key="g.name">
      <h4 class="folder">{{ g.name || t('game.journal.noFolder') }}</h4>
      <ul class="list">
        <li v-for="d in g.docs" :key="d.id">
          <button type="button" class="doc" @click="content.openDocument(d.id)">
            <span aria-hidden="true">{{ d.kind === 'session' ? '🗓' : '📜' }}</span>
            <span class="grow title">{{ d.title }}</span>
            <span
              v-if="badge(d)"
              class="small"
              :title="t(`game.journal.visibilities.${d.visibility}`)"
              :aria-label="t(`game.journal.visibilities.${d.visibility}`)"
            >
              {{ badge(d) }}
            </span>
          </button>
        </li>
      </ul>
    </section>
  </div>
</template>

<style scoped>
.journal {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 0.5rem;
  padding: 0.6rem 0.75rem;
  align-content: start;
}
.row {
  display: flex;
  gap: 0.4rem;
}
.folder {
  margin: 0.3rem 0 0.15rem;
  font-size: 0.8rem;
  color: var(--muted);
  font-weight: 600;
}
.list {
  margin: 0;
}
.doc {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 0.45rem;
  background: none;
  color: var(--fg);
  padding: 0.3rem 0.3rem;
  text-align: left;
}
.doc:hover {
  background: color-mix(in srgb, var(--accent) 12%, transparent);
}
.title {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
