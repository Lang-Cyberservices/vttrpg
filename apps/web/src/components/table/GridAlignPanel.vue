<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import {
  alignTransform,
  cellOf,
  resizeCell,
  restoreTransform,
  type AlignDraft,
} from '../../game/grid-align.js';
import { useTableStore } from '../../stores/table.js';

const props = defineProps<{
  /** Tamanho original da imagem do andar (null sem mapa carregado). */
  naturalSize: () => { width: number; height: number } | null;
}>();
const emit = defineEmits<{ close: [] }>();
const draft = defineModel<AlignDraft | null>('draft', { required: true });
const { t } = useI18n();
const table = useTableStore();
const error = ref('');
const busy = ref(false);

const cell = computed(() => (draft.value ? cellOf(draft.value) : null));
const result = computed(() =>
  draft.value && table.scene ? alignTransform(table.scene, draft.value) : null,
);
/** Paredes, luzes, tokens e névoa ficam onde estão: só avisamos. */
const hasContent = computed(
  () =>
    table.floorWalls.length > 0 ||
    table.floorLights.length > 0 ||
    table.floorTokens.length > 0 ||
    (table.scene?.fog.ops.length ?? 0) > 0,
);
/** Função, não computed: o tamanho da imagem não é reativo. */
function canRestore(): boolean {
  const s = table.scene;
  if (!s) return false;
  if (s.mapOffsetX !== 0 || s.mapOffsetY !== 0) return true;
  const n = props.naturalSize();
  if (!n) return false;
  const r = restoreTransform(n);
  return r.width !== s.width || r.height !== s.height;
}

const fmt = (n: number) => String(Math.round(n * 100) / 100);

// O v-model só reflete a mudança quando o pai renderiza de novo: mudanças
// seguidas no mesmo tick partem da última, não do valor antigo.
let pending: AlignDraft | null = null;
function patch(fn: (d: AlignDraft) => AlignDraft): void {
  const base = pending ?? draft.value;
  if (!base) return;
  pending = fn(base);
  draft.value = pending;
  void nextTick(() => (pending = null));
}

function numberOf(e: Event): number | null {
  const n = Number((e.target as HTMLInputElement).value);
  return Number.isFinite(n) ? n : null;
}

/** Mudar a contagem mantém o retângulo medido: a célula se redivide. */
function setCount(axis: 'cols' | 'rows', e: Event): void {
  const n = numberOf(e);
  if (n !== null && n >= 1) patch((d) => ({ ...d, [axis]: Math.round(n) }));
}

function setCell(axis: 'w' | 'h', e: Event): void {
  const n = numberOf(e);
  if (n === null || n < 1) return;
  patch((d) => (axis === 'w' ? { ...d, width: n * d.cols } : { ...d, height: n * d.rows }));
}

function setOrigin(axis: 'x' | 'y', e: Event): void {
  const n = numberOf(e);
  if (n !== null) patch((d) => ({ ...d, [axis]: n }));
}

async function run(fn: () => Promise<unknown>): Promise<void> {
  error.value = '';
  busy.value = true;
  try {
    await fn();
    emit('close');
  } catch (err) {
    error.value = err instanceof Error ? err.message : String(err);
  } finally {
    busy.value = false;
  }
}

function apply(): void {
  const r = result.value;
  if (r && !busy.value) void run(() => table.updateScene({ ...r }));
}

function restore(): void {
  const natural = props.naturalSize();
  const s = table.scene;
  if (!s) return;
  const frame = natural
    ? restoreTransform(natural)
    : // Sem a imagem carregada, ao menos tira o deslocamento.
      { mapOffsetX: 0, mapOffsetY: 0, width: s.width, height: s.height };
  if (confirm(t('game.gridAlign.restoreConfirm'))) void run(() => table.updateScene({ ...frame }));
}

/** Ajuste fino pelo teclado enquanto o painel está aberto. */
function onKey(e: KeyboardEvent): void {
  const target = e.target as HTMLElement | null;
  if (target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)) return;
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.key === 'Escape') {
    if (draft.value) draft.value = null;
    else emit('close');
    return;
  }
  if (!draft.value) return;
  const step = e.shiftKey ? 0.1 : 1;
  const moves: Record<string, [number, number]> = {
    ArrowLeft: [-step, 0],
    ArrowRight: [step, 0],
    ArrowUp: [0, -step],
    ArrowDown: [0, step],
  };
  const move = moves[e.key];
  if (move) {
    e.preventDefault();
    patch((d) => ({ ...d, x: d.x + move[0], y: d.y + move[1] }));
  } else if (e.key === '+' || e.key === '=') {
    patch((d) => resizeCell(d, e.shiftKey ? 1 : 0.1));
  } else if (e.key === '-' || e.key === '_') {
    patch((d) => resizeCell(d, e.shiftKey ? -1 : -0.1));
  } else if (e.key === 'Enter') {
    e.preventDefault();
    apply();
  }
}

onMounted(() => window.addEventListener('keydown', onKey));
onBeforeUnmount(() => window.removeEventListener('keydown', onKey));
</script>

<template>
  <section class="align" :aria-label="t('game.gridAlign.title')">
    <header class="head">
      <strong class="grow">{{ t('game.gridAlign.title') }}</strong>
      <button
        type="button"
        class="icon"
        :title="t('common.close')"
        :aria-label="t('common.close')"
        @click="emit('close')"
      >
        ✕
      </button>
    </header>
    <div class="body stack">
      <p class="muted small">
        {{ draft ? t('game.gridAlign.keys') : t('game.gridAlign.hint') }}
      </p>
      <template v-if="draft && cell">
        <div class="fields">
          <label>
            {{ t('game.gridAlign.cols') }}
            <input
              type="number"
              min="1"
              step="1"
              :value="draft.cols"
              @change="setCount('cols', $event)"
            />
          </label>
          <label>
            {{ t('game.gridAlign.rows') }}
            <input
              type="number"
              min="1"
              step="1"
              :value="draft.rows"
              @change="setCount('rows', $event)"
            />
          </label>
          <label>
            {{ t('game.gridAlign.cellW') }}
            <input
              type="number"
              min="1"
              step="0.1"
              :value="fmt(cell.w)"
              @change="setCell('w', $event)"
            />
          </label>
          <label>
            {{ t('game.gridAlign.cellH') }}
            <input
              type="number"
              min="1"
              step="0.1"
              :value="fmt(cell.h)"
              @change="setCell('h', $event)"
            />
          </label>
          <label>
            {{ t('game.gridAlign.originX') }}
            <input
              type="number"
              step="0.1"
              :value="fmt(draft.x)"
              @change="setOrigin('x', $event)"
            />
          </label>
          <label>
            {{ t('game.gridAlign.originY') }}
            <input
              type="number"
              step="0.1"
              :value="fmt(draft.y)"
              @change="setOrigin('y', $event)"
            />
          </label>
        </div>
        <p v-if="result" class="small">
          {{
            t('game.gridAlign.result', {
              grid: result.gridSize,
              width: result.width,
              height: result.height,
            })
          }}
        </p>
        <p v-else class="small error" role="alert">{{ t('game.gridAlign.invalid') }}</p>
        <p v-if="hasContent" class="small warn">{{ t('game.gridAlign.contentWarning') }}</p>
      </template>
      <p v-if="error" class="small error" role="alert">{{ error }}</p>
      <div class="row actions">
        <button type="button" :disabled="!result || busy || table.readOnly" @click="apply">
          {{ t('game.gridAlign.apply') }}
        </button>
        <button type="button" class="secondary" @click="emit('close')">
          {{ t('common.cancel') }}
        </button>
        <button
          type="button"
          class="link"
          :disabled="!canRestore() || busy || table.readOnly"
          :title="t('game.gridAlign.restoreHint')"
          @click="restore"
        >
          {{ t('game.gridAlign.restore') }}
        </button>
      </div>
    </div>
  </section>
</template>

<style scoped>
.align {
  position: absolute;
  top: 0.75rem;
  left: 4rem;
  width: 290px;
  background: color-mix(in srgb, var(--card) 95%, transparent);
  border: 1px solid var(--border);
  border-radius: 10px;
  box-shadow: 0 8px 24px rgb(0 0 0 / 0.3);
  z-index: 15;
}
.head {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  padding: 0.4rem 0.6rem;
  border-bottom: 1px solid var(--border);
}
.body {
  padding: 0.6rem;
  gap: 0.5rem;
}
.body p {
  margin: 0;
}
.fields {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 0.4rem 0.6rem;
}
.fields label {
  display: grid;
  gap: 0.15rem;
  font-size: 0.8rem;
}
.fields input {
  width: 100%;
  min-width: 0;
}
.error {
  color: var(--error);
}
.warn {
  color: #d97706;
}
.actions {
  flex-wrap: wrap;
}
.actions button {
  white-space: nowrap;
}
</style>
