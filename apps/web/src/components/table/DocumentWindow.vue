<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import type { DocVisibility, DocumentDto, DocumentVersionDto, SessionInfo } from '@vttrpg/shared';
import { useFloatingWindow } from '../../composables/floating.js';
import { useVttLinks } from '../../composables/vtt-links.js';
import { renderMarkdown } from '../../game/markdown.js';
import { useContentStore } from '../../stores/content.js';
import { SocketError, useTableStore } from '../../stores/table.js';
import SaveToCompendium from './SaveToCompendium.vue';

const props = defineProps<{ id: number; offset: number }>();
const { t, d } = useI18n();
const table = useTableStore();
const content = useContentStore();
const links = useVttLinks();
const { pos, z, front, startDrag, onDrag, endDrag } = useFloatingWindow({
  x: 110 + props.offset * 28,
  y: 70 + props.offset * 28,
});

const doc = ref<DocumentDto | null>(null);
const error = ref('');
const info = ref('');
const mode = ref<'view' | 'edit' | 'history'>('view');
const editorTab = ref<'write' | 'preview'>('write');

interface Draft {
  title: string;
  folder: string;
  content: string;
  visibility: DocVisibility;
  sharedWith: number[];
  session: SessionInfo | null;
  participants: string;
}
const draft = ref<Draft | null>(null);

function toDraft(x: DocumentDto): Draft {
  return {
    title: x.title,
    folder: x.folder,
    content: x.content,
    visibility: x.visibility,
    sharedWith: [...(x.sharedWith ?? [])],
    session: x.session ? { ...x.session } : null,
    participants: (x.session?.participants ?? []).join('\n'),
  };
}
const dirty = computed(() => {
  if (!draft.value || !doc.value) return false;
  return JSON.stringify(draft.value) !== JSON.stringify(toDraft(doc.value));
});

async function load(): Promise<void> {
  try {
    doc.value = await content.getDocument(props.id);
    error.value = '';
    if (!draft.value && doc.value.canEdit && !doc.value.content && !table.readOnly) edit();
  } catch (err) {
    error.value = (err as Error).message;
  }
}
onMounted(load);

// Outra pessoa salvou: recarrega se não houver edição em andamento.
const summary = computed(() => content.documents.find((x) => x.id === props.id));
watch(
  () => summary.value?.version,
  (v) => {
    if (v !== undefined && doc.value && v !== doc.value.version && !dirty.value) void load();
  },
);

const visibilityKey = computed(() =>
  table.isGm ? 'game.journal.visibilities' : 'game.journal.visibilitiesPlayer',
);
const others = computed(() =>
  table.members.filter((m) => m.userId !== table.me?.userId && m.role !== 'gm'),
);
const html = computed(() => (doc.value ? renderMarkdown(doc.value.content, links.canOpen) : ''));
const draftHtml = computed(() =>
  draft.value ? renderMarkdown(draft.value.content, links.canOpen) : '',
);
const sessionRows = computed(() => {
  const s = doc.value?.session;
  if (!s) return [];
  return [
    { label: t('game.journal.session.date'), value: s.date },
    {
      label: t('game.journal.session.participantsShort'),
      value: s.participants.join(', '),
    },
    { label: t('game.journal.session.events'), value: s.events },
    { label: t('game.journal.session.rewards'), value: s.rewards },
    { label: t('game.journal.session.pending'), value: s.pending },
  ].filter((r) => r.value);
});

function edit(): void {
  if (!doc.value) return;
  draft.value = toDraft(doc.value);
  editorTab.value = 'write';
  mode.value = 'edit';
}
function cancel(): void {
  if (dirty.value && !confirm(t('game.journal.unsaved'))) return;
  draft.value = null;
  mode.value = 'view';
}
function close(): void {
  if (dirty.value && !confirm(t('game.journal.unsaved'))) return;
  content.closeDocument(props.id);
}

async function save(): Promise<void> {
  const x = doc.value;
  const dr = draft.value;
  if (!x || !dr) return;
  error.value = '';
  info.value = '';
  try {
    const session = dr.session
      ? {
          ...dr.session,
          participants: dr.participants
            .split('\n')
            .map((p) => p.trim())
            .filter(Boolean),
        }
      : null;
    doc.value = await content.updateDocument(x.id, x.version, {
      title: dr.title,
      folder: dr.folder,
      content: dr.content,
      visibility: dr.visibility,
      ...(dr.visibility === 'users' ? { sharedWith: dr.sharedWith } : {}),
      ...(x.kind === 'session' ? { session } : {}),
    });
    draft.value = null;
    mode.value = 'view';
    info.value = t('game.journal.saved');
  } catch (err) {
    if (err instanceof SocketError && err.code === 'conflict') {
      error.value = t('game.journal.conflict');
      if (err.current) doc.value = err.current as DocumentDto;
    } else error.value = (err as Error).message;
  }
}

async function remove(): Promise<void> {
  if (!doc.value || !confirm(t('common.confirmDelete'))) return;
  try {
    await content.deleteDocument(doc.value.id);
  } catch (err) {
    error.value = (err as Error).message;
  }
}

function fillOnline(): void {
  if (!draft.value) return;
  draft.value.participants = table.members
    .filter((m) => m.online)
    .map((m) => m.displayName)
    .join('\n');
}

// ---------- Editor ----------

const textarea = ref<HTMLTextAreaElement | null>(null);
function wrap(before: string, after = before, placeholder = ''): void {
  const el = textarea.value;
  const dr = draft.value;
  if (!el || !dr) return;
  const { selectionStart: a, selectionEnd: b } = el;
  const middle = dr.content.slice(a, b) || placeholder;
  dr.content = dr.content.slice(0, a) + before + middle + after + dr.content.slice(b);
  void nextTick(() => {
    el.focus();
    el.setSelectionRange(a + before.length, a + before.length + middle.length);
  });
}
function linePrefix(prefix: string): void {
  const el = textarea.value;
  const dr = draft.value;
  if (!el || !dr) return;
  const start = dr.content.lastIndexOf('\n', el.selectionStart - 1) + 1;
  dr.content = dr.content.slice(0, start) + prefix + dr.content.slice(start);
  void nextTick(() => el.focus());
}

const linkOptions = computed(() => {
  const groups: { type: string; label: string; items: { id: number; name: string }[] }[] = [
    {
      type: 'actor',
      label: t('game.journal.linkTypes.actor'),
      items: table.actors.map((a) => ({ id: a.id, name: a.name })),
    },
    {
      type: 'token',
      label: t('game.journal.linkTypes.token'),
      items: table.tokens.map((x) => ({ id: x.id, name: x.name })),
    },
    {
      type: 'doc',
      label: t('game.journal.linkTypes.doc'),
      items: content.documents
        .filter((x) => x.id !== props.id)
        .map((x) => ({ id: x.id, name: x.title })),
    },
  ];
  if (table.isGm) {
    groups.splice(1, 0, {
      type: 'scene',
      label: t('game.journal.linkTypes.scene'),
      items: table.scenes.map((s) => ({ id: s.id, name: s.name })),
    });
  }
  return groups.filter((g) => g.items.length);
});
function insertLink(e: Event): void {
  const sel = e.target as HTMLSelectElement;
  const [type, id] = sel.value.split('/');
  sel.value = '';
  const group = linkOptions.value.find((g) => g.type === type);
  const item = group?.items.find((x) => String(x.id) === id);
  if (!item) return;
  const label = item.name.replace(/[[\]]/g, '');
  wrap(`[${label}](vtt:${type}/${id})`, '');
}

// ---------- Histórico ----------

const history = ref<DocumentVersionDto[]>([]);
const viewing = ref<{ id: number; n: number; html: string } | null>(null);
async function openHistory(): Promise<void> {
  if (!doc.value) return;
  error.value = '';
  try {
    history.value = await content.versions(doc.value.id);
    viewing.value = null;
    mode.value = 'history';
  } catch (err) {
    error.value = (err as Error).message;
  }
}
async function showVersion(v: DocumentVersionDto): Promise<void> {
  if (!doc.value) return;
  try {
    const full = await content.version(doc.value.id, v.id);
    viewing.value = { id: v.id, n: v.n, html: renderMarkdown(full.content, links.canOpen) };
  } catch (err) {
    error.value = (err as Error).message;
  }
}
async function restoreVersion(): Promise<void> {
  const x = doc.value;
  const v = viewing.value;
  if (!x || !v || !confirm(t('game.journal.restoreConfirm', { n: v.n }))) return;
  try {
    doc.value = await content.restore(x.id, v.id, x.version);
    mode.value = 'view';
  } catch (err) {
    error.value = (err as Error).message;
  }
}
const memberName = (id: number | null) =>
  table.members.find((m) => m.userId === id)?.displayName ?? '—';
</script>

<template>
  <section
    class="docwin"
    :class="{ editing: mode === 'edit' }"
    role="dialog"
    :aria-label="doc?.title ?? ''"
    :style="{
      left: `${pos.x}px`,
      top: `${pos.y}px`,
      maxHeight: `calc(100% - ${pos.y + 16}px)`,
      zIndex: z,
    }"
    @pointerdown="front"
  >
    <header
      class="head"
      @pointerdown="startDrag"
      @pointermove="onDrag"
      @pointerup="endDrag"
      @pointercancel="endDrag"
    >
      <span aria-hidden="true">{{ doc?.kind === 'session' ? '🗓' : '📜' }}</span>
      <strong class="grow title">{{ doc?.title ?? t('common.loading') }}</strong>
      <template v-if="doc?.canEdit && !table.readOnly && mode !== 'edit'">
        <button type="button" class="icon" :title="t('game.journal.edit')" @click="edit">✎</button>
      </template>
      <button
        v-if="doc && mode !== 'history'"
        type="button"
        class="icon"
        :title="t('game.journal.history')"
        :aria-label="t('game.journal.history')"
        @click="openHistory"
      >
        🕘
      </button>
      <button
        type="button"
        class="icon"
        :title="t('common.close')"
        :aria-label="t('common.close')"
        @click="close"
      >
        ✕
      </button>
    </header>

    <div class="body">
      <p v-if="error" class="status error small" role="alert">{{ error }}</p>
      <p v-if="info && mode === 'view'" class="muted small" role="status">{{ info }}</p>

      <template v-if="doc && mode === 'view'">
        <p class="muted small">
          {{ t(`${visibilityKey}.${doc.visibility}`) }}
          <template v-if="doc.folder"> · {{ doc.folder }}</template>
          · {{ d(new Date(doc.updatedAt), 'short') }}
        </p>
        <dl v-if="sessionRows.length" class="session small">
          <template v-for="r in sessionRows" :key="r.label">
            <dt>{{ r.label }}</dt>
            <dd>{{ r.value }}</dd>
          </template>
        </dl>
        <!-- eslint-disable-next-line vue/no-v-html -- saída do renderMarkdown (DOMPurify) -->
        <div class="markdown" @click="links.onClick" v-html="html" />
        <div v-if="!table.readOnly" class="foot">
          <SaveToCompendium v-if="table.isGm || doc.canEdit" :document-id="doc.id" />
        </div>
      </template>

      <form v-else-if="doc && draft && mode === 'edit'" class="stack" @submit.prevent="save">
        <div class="row">
          <label class="grow">
            {{ t('game.journal.title') }}
            <input v-model="draft.title" maxlength="150" required />
          </label>
          <label class="folder">
            {{ t('game.journal.folder') }}
            <input v-model="draft.folder" maxlength="60" />
          </label>
        </div>
        <label>
          {{ t('game.journal.visibility') }}
          <select v-model="draft.visibility">
            <option v-for="v in ['gm', 'all', 'users']" :key="v" :value="v">
              {{ t(`${visibilityKey}.${v}`) }}
            </option>
          </select>
        </label>
        <fieldset v-if="draft.visibility === 'users'" class="group">
          <p v-if="!others.length" class="muted small">{{ t('game.journal.noPlayers') }}</p>
          <label v-for="m in others" :key="m.userId" class="check">
            <input v-model="draft.sharedWith" type="checkbox" :value="m.userId" />
            {{ m.displayName }}
          </label>
        </fieldset>

        <fieldset v-if="draft.session" class="group">
          <legend>{{ t('game.journal.session.title') }}</legend>
          <label>
            {{ t('game.journal.session.date') }}
            <input v-model="draft.session.date" type="date" />
          </label>
          <label>
            {{ t('game.journal.session.participants') }}
            <textarea v-model="draft.participants" rows="3" />
          </label>
          <button type="button" class="secondary small" @click="fillOnline">
            {{ t('game.journal.session.fillOnline') }}
          </button>
          <label>
            {{ t('game.journal.session.events') }}
            <textarea v-model="draft.session.events" rows="3" maxlength="10000" />
          </label>
          <label>
            {{ t('game.journal.session.rewards') }}
            <textarea v-model="draft.session.rewards" rows="2" maxlength="10000" />
          </label>
          <label>
            {{ t('game.journal.session.pending') }}
            <textarea v-model="draft.session.pending" rows="2" maxlength="10000" />
          </label>
        </fieldset>

        <div class="editor-bar" role="toolbar">
          <button
            type="button"
            :class="{ active: editorTab === 'write' }"
            @click="editorTab = 'write'"
          >
            {{ t('game.journal.write') }}
          </button>
          <button
            type="button"
            :class="{ active: editorTab === 'preview' }"
            @click="editorTab = 'preview'"
          >
            {{ t('game.journal.preview') }}
          </button>
          <span class="grow" />
          <template v-if="editorTab === 'write'">
            <button
              type="button"
              class="icon"
              :title="t('game.journal.bold')"
              @click="wrap('**', '**', t('game.journal.sample'))"
            >
              <b>B</b>
            </button>
            <button
              type="button"
              class="icon"
              :title="t('game.journal.italic')"
              @click="wrap('_', '_', t('game.journal.sample'))"
            >
              <i>I</i>
            </button>
            <button
              type="button"
              class="icon"
              :title="t('game.journal.heading')"
              @click="linePrefix('## ')"
            >
              H
            </button>
            <button
              type="button"
              class="icon"
              :title="t('game.journal.list')"
              @click="linePrefix('- ')"
            >
              •
            </button>
            <select
              class="link-pick"
              :aria-label="t('game.journal.insertLink')"
              @change="insertLink"
            >
              <option value="">🔗 {{ t('game.journal.insertLink') }}</option>
              <optgroup v-for="g in linkOptions" :key="g.type" :label="g.label">
                <option v-for="x in g.items" :key="x.id" :value="`${g.type}/${x.id}`">
                  {{ x.name }}
                </option>
              </optgroup>
            </select>
          </template>
        </div>
        <label v-show="editorTab === 'write'">
          <span class="sr-only">{{
            draft.session ? t('game.journal.session.summary') : t('game.journal.write')
          }}</span>
          <textarea
            ref="textarea"
            v-model="draft.content"
            class="mono content"
            rows="14"
            maxlength="200000"
          />
        </label>
        <!-- eslint-disable-next-line vue/no-v-html -- saída do renderMarkdown (DOMPurify) -->
        <div v-if="editorTab === 'preview'" class="markdown preview" v-html="draftHtml" />

        <div class="row">
          <button type="submit" :disabled="!dirty">{{ t('common.save') }}</button>
          <button type="button" class="secondary" @click="cancel">{{ t('common.cancel') }}</button>
          <span class="grow" />
          <button type="button" class="secondary danger" @click="remove">
            {{ t('common.delete') }}
          </button>
        </div>
      </form>

      <template v-else-if="doc && mode === 'history'">
        <button type="button" class="secondary small back" @click="mode = 'view'">
          ← {{ t('common.back') }}
        </button>
        <p v-if="!history.length" class="muted small">{{ t('game.journal.noHistory') }}</p>
        <ul class="list versions">
          <li v-for="v in history" :key="v.id">
            <button
              type="button"
              class="version"
              :class="{ active: viewing?.id === v.id }"
              @click="showVersion(v)"
            >
              <strong>v{{ v.n }}</strong>
              <span class="grow">{{ v.title }}</span>
              <span class="muted small">
                {{ memberName(v.userId) }} · {{ d(new Date(v.createdAt), 'short') }}
              </span>
            </button>
          </li>
        </ul>
        <template v-if="viewing">
          <!-- eslint-disable-next-line vue/no-v-html -- saída do renderMarkdown (DOMPurify) -->
          <div class="markdown preview" v-html="viewing.html" />
          <button v-if="doc.canEdit && !table.readOnly" type="button" @click="restoreVersion">
            {{ t('game.journal.restore') }}
          </button>
        </template>
      </template>
    </div>
  </section>
</template>

<style scoped>
.docwin {
  position: absolute;
  width: 400px;
  max-height: calc(100% - 2rem);
  display: flex;
  flex-direction: column;
  background: var(--card);
  border: 1px solid var(--border);
  border-radius: 10px;
  box-shadow: 0 10px 30px rgb(0 0 0 / 0.35);
}
.docwin.editing {
  width: 520px;
}
.head {
  display: flex;
  align-items: center;
  gap: 0.4rem;
  padding: 0.45rem 0.6rem;
  border-bottom: 1px solid var(--border);
  cursor: move;
  user-select: none;
  touch-action: none;
}
.title {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.body {
  overflow-y: auto;
  overflow-x: hidden;
  padding: 0.6rem 0.75rem 0.8rem;
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 0.55rem;
}
.body :is(input, select, textarea) {
  box-sizing: border-box;
  max-width: 100%;
  min-width: 0;
}
.row {
  display: flex;
  gap: 0.4rem;
  align-items: end;
}
.folder {
  width: 9rem;
}
.group {
  border: 1px solid var(--border);
  border-radius: 8px;
  padding: 0.35rem 0.6rem 0.5rem;
  display: grid;
  gap: 0.35rem;
}
legend {
  font-size: 0.85rem;
  color: var(--muted);
}
.check {
  display: flex !important;
  align-items: center;
  gap: 0.35rem;
}
.session {
  display: grid;
  grid-template-columns: auto 1fr;
  gap: 0.15rem 0.6rem;
  margin: 0;
  padding: 0.4rem 0.5rem;
  border: 1px solid var(--border);
  border-radius: 8px;
}
.session dt {
  color: var(--muted);
}
.session dd {
  margin: 0;
  white-space: pre-wrap;
}
.editor-bar {
  display: flex;
  align-items: center;
  gap: 0.25rem;
  flex-wrap: wrap;
}
.editor-bar > button:not(.icon) {
  background: none;
  color: var(--muted);
  border-radius: 0;
  border-bottom: 2px solid transparent;
  padding: 0.2rem 0.4rem;
}
.editor-bar > button.active {
  color: var(--fg);
  border-bottom-color: var(--accent);
}
.editor-bar .icon {
  width: 1.9rem;
  height: 1.9rem;
}
.link-pick {
  width: 9rem;
  font-size: 0.85rem;
}
.content {
  width: 100%;
  resize: vertical;
  font-size: 0.9rem;
}
.preview {
  border: 1px dashed var(--border);
  border-radius: 8px;
  padding: 0.4rem 0.6rem;
  min-height: 6rem;
}
.version {
  width: 100%;
  display: flex;
  gap: 0.5rem;
  align-items: center;
  background: none;
  color: var(--fg);
  text-align: left;
  padding: 0.3rem;
}
.version.active {
  background: color-mix(in srgb, var(--accent) 15%, transparent);
}
.back {
  justify-self: start;
}
.danger {
  color: var(--error);
}
.foot {
  border-top: 1px solid var(--border);
  padding-top: 0.5rem;
}
.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip: rect(0 0 0 0);
}
</style>
