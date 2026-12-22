<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import type { EntryDto, EntryKind, EntrySummaryDto, FieldDef, SheetValues } from '@vttrpg/shared';
import { useLocalized } from '../../composables/localized.js';
import { renderMarkdown } from '../../game/markdown.js';
import { ENTRY_DRAG_TYPE, useContentStore, type EntryDrag } from '../../stores/content.js';
import { useAuthStore } from '../../stores/auth.js';
import { useTableStore } from '../../stores/table.js';

const props = defineProps<{ viewCenter: () => { x: number; y: number } }>();
const { t } = useI18n();
const L = useLocalized();
const table = useTableStore();
const content = useContentStore();
const auth = useAuthStore();

const source = ref('');
const kind = ref<EntryKind | ''>('');
const q = ref('');
const list = ref<EntrySummaryDto[]>([]);
const total = ref(0);
const loading = ref(false);
const error = ref('');
const info = ref('');
const selected = ref<Set<string>>(new Set());
const preview = ref<EntryDto | null>(null);
const previewEl = ref<HTMLElement | null>(null);

const groups = computed(() => {
  const by = (k: 'pack' | 'campaign' | 'user') => content.sources.filter((s) => s.kind === k);
  return [
    { id: 'pack', label: t('game.compendium.packs'), items: by('pack') },
    { id: 'campaign', label: t('game.compendium.campaign'), items: by('campaign') },
    { id: 'user', label: t('game.compendium.user'), items: by('user') },
  ].filter((g) => g.items.length);
});
const current = computed(() => content.sources.find((s) => s.source === source.value) ?? null);
const compendiumId = computed(() =>
  current.value && current.value.kind !== 'pack' ? Number(source.value.split(':')[1]) : null,
);
const canImport = computed(() => table.isGm && !table.readOnly);

// Escolhe uma fonte assim que a lista chega (ou se a atual sumir).
watch(
  () => content.sources,
  (all) => {
    if (!all.some((s) => s.source === source.value)) source.value = all[0]?.source ?? '';
  },
  { immediate: true },
);
onMounted(() => {
  if (!content.sources.length) void content.loadSources().catch(() => undefined);
});

async function load(more = false): Promise<void> {
  if (!source.value) {
    list.value = [];
    total.value = 0;
    return;
  }
  loading.value = true;
  error.value = '';
  try {
    const res = await content.entries(source.value, {
      kind: kind.value || undefined,
      q: q.value.trim() || undefined,
      offset: more ? list.value.length : 0,
    });
    list.value = more ? [...list.value, ...res.entries] : res.entries;
    total.value = res.total;
  } catch (err) {
    error.value = (err as Error).message;
  } finally {
    loading.value = false;
  }
}
let searchTimer: ReturnType<typeof setTimeout> | undefined;
watch([source, kind], () => {
  selected.value = new Set();
  preview.value = null;
  void load();
});
watch(q, () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => void load(), 250);
});
watch(
  () => content.changedSource,
  (c) => {
    if (c?.source === source.value) {
      void load();
      if (preview.value) void open(preview.value);
    }
  },
);

const folders = computed(() => {
  const out: { name: string; entries: EntrySummaryDto[] }[] = [];
  for (const e of list.value) {
    const name = e.folder ?? '';
    let g = out.find((x) => x.name === name);
    if (!g) out.push((g = { name, entries: [] }));
    g.entries.push(e);
  }
  return out;
});

function toggle(key: string): void {
  const next = new Set(selected.value);
  if (next.has(key)) next.delete(key);
  else next.add(key);
  selected.value = next;
}

async function open(e: EntrySummaryDto): Promise<void> {
  error.value = '';
  try {
    preview.value = await content.entry(e.source, e.key);
    await nextTick();
    previewEl.value?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  } catch (err) {
    error.value = (err as Error).message;
    preview.value = null;
  }
}

function icon(e: EntrySummaryDto): string {
  if (e.kind === 'document') return '📜';
  if (e.kind === 'actor') return '👤';
  return table.system?.itemTypes.find((x) => x.id === e.type)?.icon ?? '📦';
}
function typeLabel(e: EntrySummaryDto): string {
  if (e.kind === 'actor') return L(table.actorType(e.type ?? '')?.label) || (e.type ?? '');
  if (e.kind === 'item') {
    return L(table.system?.itemTypes.find((x) => x.id === e.type)?.label) || (e.type ?? '');
  }
  return t('game.compendium.kinds.document');
}

// ---------- Prévia ----------

function fieldRows(fields: FieldDef[], data: SheetValues): { label: string; value: string }[] {
  const out: { label: string; value: string }[] = [];
  for (const f of fields) {
    let value: string;
    if (f.type === 'resource') {
      const v = data[`${f.key}.value`];
      const m = data[`${f.key}.max`];
      if (v === undefined && m === undefined) continue;
      value = `${v ?? '—'}/${m ?? '—'}`;
    } else {
      const v = data[f.key];
      // Booleanos falsos e textos vazios só fariam volume na prévia.
      if (v === undefined || v === '' || v === false) continue;
      value = typeof v === 'boolean' ? (v ? t('game.sheet.yes') : t('game.sheet.no')) : String(v);
    }
    out.push({ label: L(f.label), value });
  }
  return out;
}
const previewRows = computed(() => {
  const p = preview.value;
  const c = p?.content;
  if (!c || c.kind === 'document') return [];
  const type = c.type;
  const fields =
    c.kind === 'actor'
      ? (table.actorType(type)?.fields ?? [])
      : (table.system?.itemTypes.find((x) => x.id === type)?.fields ?? []);
  return fieldRows(fields, c.data);
});
const previewItems = computed(() =>
  preview.value?.content.kind === 'actor' ? preview.value.content.items : [],
);
const previewHtml = computed(() =>
  preview.value?.content.kind === 'document'
    ? renderMarkdown(preview.value.content.content, () => false)
    : '',
);

// ---------- Importar e colocar ----------

async function run(fn: () => Promise<unknown>, done?: string): Promise<void> {
  error.value = '';
  info.value = '';
  try {
    await fn();
    if (done) info.value = done;
  } catch (err) {
    error.value = (err as Error).message;
  }
}

function importSelected(): Promise<void> {
  const keys = list.value.filter((e) => selected.value.has(e.key) && !e.error).map((e) => e.key);
  return run(async () => {
    await content.importEntries(source.value, keys);
    selected.value = new Set();
  }, t('game.compendium.imported'));
}
function importOne(e: EntryDto): Promise<void> {
  return run(() => content.importEntries(e.source, [e.key]), t('game.compendium.imported'));
}
function place(e: EntryDto): Promise<void> {
  return run(() => content.placeEntry(e.source, e.key, props.viewCenter()));
}

const inventoryActors = computed(() => table.actors.filter((a) => a.myLevel === 'owner'));
const addTarget = ref<number | null>(null);
function addToInventory(e: EntryDto): Promise<void> {
  const id = addTarget.value;
  if (!id) return Promise.resolve();
  return run(() => content.importEntries(e.source, [e.key], id), t('game.compendium.imported'));
}

function onDragStart(ev: DragEvent, e: EntrySummaryDto): void {
  if (!ev.dataTransfer) return;
  const payload: EntryDrag = { source: e.source, key: e.key, kind: e.kind };
  ev.dataTransfer.setData(ENTRY_DRAG_TYPE, JSON.stringify(payload));
  ev.dataTransfer.setData('text/plain', e.name);
  ev.dataTransfer.effectAllowed = 'copy';
}

// ---------- Gerenciar compêndios ----------

const creating = ref(false);
const form = ref({ name: '', scope: 'campaign' as 'campaign' | 'user', playerVisible: false });
function createCompendium(): Promise<void> {
  return run(async () => {
    const scope = table.isGm ? form.value.scope : 'user';
    source.value = await content.createCompendium({
      scope,
      name: form.value.name,
      playerVisible: scope === 'campaign' && form.value.playerVisible,
    });
    creating.value = false;
    form.value.name = '';
  });
}
function togglePlayerVisible(): Promise<void> {
  const c = current.value;
  if (!c || compendiumId.value === null) return Promise.resolve();
  return run(() =>
    content.updateCompendium(compendiumId.value!, Number(c.version), {
      playerVisible: !c.playerVisible,
    }),
  );
}
function renameCompendium(): Promise<void> {
  const c = current.value;
  const name = c && prompt(t('game.compendium.name'), L(c.name));
  if (!c || !name?.trim() || compendiumId.value === null) return Promise.resolve();
  return run(() =>
    content.updateCompendium(compendiumId.value!, Number(c.version), { name: name.trim() }),
  );
}
// Compartilhar conteúdo: o compêndio vira um zip de pacote (M8).
const exporting = ref(false);
const exportForm = ref({ id: '', version: '1.0.0', license: '', attribution: '', authors: '' });
function startExport(): void {
  const c = current.value;
  if (!c) return;
  const slug = L(c.name)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  exportForm.value = {
    id: /^[a-z]/.test(slug) ? slug : `pacote-${slug || 'novo'}`,
    version: '1.0.0',
    license: exportForm.value.license,
    attribution: exportForm.value.attribution,
    authors: exportForm.value.authors || (auth.user?.displayName ?? ''),
  };
  exporting.value = true;
}
function exportPack(): Promise<void> {
  const c = current.value;
  if (!c || compendiumId.value === null) return Promise.resolve();
  const f = exportForm.value;
  return run(async () => {
    const res = await fetch(`/api/compendiums/${compendiumId.value}/export-pack`, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        id: f.id.trim(),
        name: L(c.name),
        version: f.version.trim(),
        license: f.license.trim(),
        ...(f.attribution.trim() ? { attribution: f.attribution.trim() } : {}),
        authors: f.authors
          .split(',')
          .map((a) => a.trim())
          .filter(Boolean),
      }),
    });
    if (!res.ok) {
      const body = (await res.json().catch(() => ({}))) as {
        message?: string;
        details?: { errors?: string[] } | unknown[];
      };
      const extra =
        body.details && !Array.isArray(body.details) && body.details.errors
          ? `: ${body.details.errors.join('; ')}`
          : '';
      throw new Error((body.message ?? res.statusText) + extra);
    }
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${f.id.trim()}-${f.version.trim()}.zip`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
    exporting.value = false;
    const skipped = Number(res.headers.get('X-Pack-Skipped') ?? 0);
    info.value = t('game.compendium.exported', {
      n: Number(res.headers.get('X-Pack-Entries') ?? 0),
    });
    if (skipped) info.value += ' ' + t('game.compendium.exportSkipped', { n: skipped });
  });
}
function deleteCompendium(): Promise<void> {
  if (compendiumId.value === null || !confirm(t('common.confirmDelete'))) {
    return Promise.resolve();
  }
  return run(() => content.deleteCompendium(compendiumId.value!));
}
function deleteEntry(e: EntryDto): Promise<void> {
  if (!confirm(t('common.confirmDelete'))) return Promise.resolve();
  return run(async () => {
    await content.deleteEntry(Number(e.key));
    preview.value = null;
    await load();
  });
}
</script>

<template>
  <div class="compendium">
    <div class="row">
      <label class="grow">
        <span class="sr-only">{{ t('game.compendium.source') }}</span>
        <select v-model="source" :aria-label="t('game.compendium.source')">
          <optgroup v-for="g in groups" :key="g.id" :label="g.label">
            <option v-for="s in g.items" :key="s.source" :value="s.source">
              {{ L(s.name) }}{{ s.errors.length ? ' ⚠' : '' }}
            </option>
          </optgroup>
        </select>
      </label>
      <button
        type="button"
        class="icon"
        :title="t('game.compendium.new')"
        :aria-label="t('game.compendium.new')"
        :aria-expanded="creating"
        @click="creating = !creating"
      >
        ＋
      </button>
    </div>

    <form v-if="creating" class="stack card-inset" @submit.prevent="createCompendium">
      <label>
        {{ t('game.compendium.name') }}
        <input v-model="form.name" maxlength="100" required />
      </label>
      <label v-if="table.isGm">
        {{ t('game.compendium.scope') }}
        <select v-model="form.scope">
          <option value="campaign">{{ t('game.compendium.campaign') }}</option>
          <option value="user">{{ t('game.compendium.user') }}</option>
        </select>
      </label>
      <label v-if="table.isGm && form.scope === 'campaign'" class="check">
        <input v-model="form.playerVisible" type="checkbox" />
        {{ t('game.compendium.playerVisible') }}
      </label>
      <button type="submit">{{ t('common.create') }}</button>
    </form>

    <p v-if="!content.sources.length" class="muted small">{{ t('game.compendium.noSources') }}</p>

    <details v-if="current" class="source-info small">
      <summary class="muted">
        {{ L(current.description) || L(current.name) }}
      </summary>
      <p v-if="current.license">{{ t('game.compendium.license', { license: current.license }) }}</p>
      <p v-if="current.authors.length">
        {{ t('game.compendium.authors', { authors: current.authors.join(', ') }) }}
      </p>
      <p v-if="current.attribution" class="muted">{{ current.attribution }}</p>
      <p v-if="current.errors.length" class="status error">
        {{ t('game.compendium.problems', { errors: current.errors.join('; ') }) }}
      </p>
      <div v-if="current.editable && current.kind !== 'pack'" class="row wrap">
        <button type="button" class="secondary small" @click="renameCompendium">
          {{ t('game.journal.edit') }}
        </button>
        <label v-if="current.kind === 'campaign'" class="check">
          <input type="checkbox" :checked="!!current.playerVisible" @change="togglePlayerVisible" />
          {{ t('game.compendium.playerVisible') }}
        </label>
        <button type="button" class="secondary small" @click="startExport">
          {{ t('game.compendium.exportPack') }}
        </button>
        <button type="button" class="secondary small danger" @click="deleteCompendium">
          {{ t('game.compendium.deleteSource') }}
        </button>
      </div>
      <form v-if="exporting" class="stack export-form" @submit.prevent="exportPack">
        <p class="muted">{{ t('game.compendium.exportHint') }}</p>
        <div class="row wrap">
          <label class="grow">
            {{ t('game.compendium.packId') }}
            <input v-model="exportForm.id" required pattern="[a-z][a-z0-9\-]{1,40}" class="mono" />
          </label>
          <label>
            {{ t('game.compendium.packVersion') }}
            <input v-model="exportForm.version" required pattern="\d+\.\d+\.\d+" class="mono ver" />
          </label>
        </div>
        <label>
          {{ t('game.compendium.packLicense') }}
          <input v-model="exportForm.license" required maxlength="100" placeholder="CC-BY-4.0" />
        </label>
        <label>
          {{ t('game.compendium.packAuthors') }}
          <input v-model="exportForm.authors" required maxlength="400" />
        </label>
        <label>
          {{ t('game.compendium.packAttribution') }}
          <textarea v-model="exportForm.attribution" rows="2" maxlength="2000" />
        </label>
        <div class="row">
          <button type="submit" class="small">{{ t('game.compendium.exportDownload') }}</button>
          <button type="button" class="secondary small" @click="exporting = false">
            {{ t('common.cancel') }}
          </button>
        </div>
      </form>
    </details>

    <div v-if="current" class="row">
      <select v-model="kind" class="kind" :aria-label="t('game.items.type')">
        <option value="">{{ t('game.compendium.kinds.all') }}</option>
        <option value="actor">{{ t('game.compendium.kinds.actor') }}</option>
        <option value="item">{{ t('game.compendium.kinds.item') }}</option>
        <option value="document">{{ t('game.compendium.kinds.document') }}</option>
      </select>
      <input
        v-model="q"
        type="search"
        class="grow"
        maxlength="100"
        :placeholder="t('game.compendium.search')"
        :aria-label="t('game.compendium.search')"
      />
    </div>

    <p v-if="error" class="status error small" role="alert">{{ error }}</p>
    <p v-if="info" class="status small" role="status">{{ info }}</p>
    <p v-if="canImport && list.length" class="muted small">{{ t('game.compendium.dragHint') }}</p>

    <article v-if="preview" ref="previewEl" class="preview">
      <header class="row">
        <img v-if="preview.imageUrl" :src="preview.imageUrl" alt="" class="avatar" />
        <strong class="grow">{{ preview.name }}</strong>
        <span class="muted small">{{ typeLabel(preview) }}</span>
        <button
          type="button"
          class="icon"
          :title="t('common.close')"
          :aria-label="t('common.close')"
          @click="preview = null"
        >
          ✕
        </button>
      </header>
      <p v-if="preview.error" class="status error small">
        {{ t('game.compendium.invalid', { error: preview.error }) }}
      </p>
      <dl v-if="previewRows.length" class="fields small">
        <template v-for="r in previewRows" :key="r.label">
          <dt>{{ r.label }}</dt>
          <dd>{{ r.value }}</dd>
        </template>
      </dl>
      <template v-if="previewItems.length">
        <h4 class="folder">{{ t('game.compendium.items') }}</h4>
        <ul class="small items">
          <li v-for="(it, i) in previewItems" :key="i">
            {{ it.name }}
            <span v-if="it.data.dano" class="muted">
              · {{ it.data.bonus_ataque !== undefined ? `+${it.data.bonus_ataque} · ` : ''
              }}{{ it.data.dano }}
            </span>
          </li>
        </ul>
      </template>
      <!-- eslint-disable-next-line vue/no-v-html -- saída do renderMarkdown (DOMPurify) -->
      <div v-if="previewHtml" class="markdown" v-html="previewHtml" />

      <div v-if="!preview.error" class="row wrap">
        <template v-if="canImport">
          <button
            v-if="preview.kind === 'actor' && table.scene"
            type="button"
            @click="place(preview)"
          >
            {{ t('game.compendium.place') }}
          </button>
          <button type="button" class="secondary" @click="importOne(preview)">
            {{ t('game.compendium.importSelected', { n: 1 }) }}
          </button>
        </template>
        <button
          v-if="current?.editable && current.kind !== 'pack'"
          type="button"
          class="secondary danger"
          @click="deleteEntry(preview)"
        >
          {{ t('game.compendium.deleteEntry') }}
        </button>
      </div>
      <div v-if="canImport && preview.kind === 'item' && !preview.error" class="row">
        <select v-model="addTarget" class="grow" :aria-label="t('game.compendium.addTo')">
          <option :value="null">{{ t('game.compendium.addTo') }}…</option>
          <option v-for="a in inventoryActors" :key="a.id" :value="a.id">{{ a.name }}</option>
        </select>
        <button type="button" :disabled="!addTarget" @click="addToInventory(preview)">
          {{ t('game.compendium.add') }}
        </button>
      </div>
    </article>
    <div class="entries" :aria-busy="loading">
      <p v-if="current && !loading && !list.length" class="muted small">
        {{ t('game.compendium.empty') }}
      </p>
      <section v-for="g in folders" :key="g.name">
        <h4 v-if="g.name" class="folder">{{ g.name }}</h4>
        <ul class="list">
          <li
            v-for="e in g.entries"
            :key="e.key"
            class="entry"
            :class="{ active: preview?.key === e.key, invalid: !!e.error }"
            :draggable="canImport && !e.error && e.kind !== 'document'"
            @dragstart="onDragStart($event, e)"
          >
            <input
              v-if="canImport"
              type="checkbox"
              :checked="selected.has(e.key)"
              :disabled="!!e.error"
              :aria-label="e.name"
              @change="toggle(e.key)"
            />
            <button type="button" class="entry-open" @click="open(e)">
              <span aria-hidden="true">{{ icon(e) }}</span>
              <span class="grow name">{{ e.name }}</span>
              <span class="muted small">{{ e.error ? '⚠' : typeLabel(e) }}</span>
            </button>
          </li>
        </ul>
      </section>
      <button
        v-if="list.length < total"
        type="button"
        class="secondary small"
        :disabled="loading"
        @click="load(true)"
      >
        {{ t('game.compendium.more') }}
      </button>
    </div>

    <div v-if="canImport && selected.size" class="row">
      <button type="button" class="grow" @click="importSelected">
        {{ t('game.compendium.importSelected', { n: selected.size }) }}
      </button>
    </div>
  </div>
</template>

<style scoped>
.compendium {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 0.5rem;
  padding: 0.6rem 0.75rem;
  align-content: start;
}
.row {
  display: flex;
  gap: 0.4rem;
  align-items: center;
}
.row.wrap {
  flex-wrap: wrap;
}
.row select,
.row input[type='search'] {
  min-width: 0;
}
.kind {
  width: 7.5rem;
}
.card-inset {
  border: 1px solid var(--border);
  border-radius: 8px;
  padding: 0.5rem;
}
.check {
  display: flex !important;
  align-items: center;
  gap: 0.35rem;
}
.source-info p {
  margin: 0.25rem 0;
}
.folder {
  margin: 0.4rem 0 0.15rem;
  font-size: 0.8rem;
  color: var(--muted);
  font-weight: 600;
}
.entries .list {
  margin: 0;
}
.entry {
  display: flex;
  align-items: center;
  gap: 0.35rem;
  border-radius: 6px;
}
.entry[draggable='true'] {
  cursor: grab;
}
.entry.active {
  background: color-mix(in srgb, var(--accent) 15%, transparent);
}
.entry.invalid .name {
  text-decoration: line-through;
  opacity: 0.7;
}
.entry-open {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 0.4rem;
  background: none;
  color: var(--fg);
  padding: 0.25rem 0.3rem;
  text-align: left;
}
.entry-open .name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.preview {
  border: 1px solid var(--border);
  border-radius: 8px;
  padding: 0.5rem 0.6rem;
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 0.45rem;
}
.avatar {
  width: 1.8rem;
  height: 1.8rem;
  border-radius: 50%;
  object-fit: cover;
}
.fields {
  display: grid;
  grid-template-columns: auto 1fr;
  gap: 0.15rem 0.6rem;
  margin: 0;
}
.fields dt {
  color: var(--muted);
}
.fields dd {
  margin: 0;
  overflow-wrap: anywhere;
}
.items {
  margin: 0;
  padding-left: 1.1rem;
}
.danger {
  color: var(--error);
}
.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip: rect(0 0 0 0);
}
.export-form {
  margin-top: 0.5rem;
  gap: 0.4rem;
}
.export-form .ver {
  width: 6rem;
}
</style>
