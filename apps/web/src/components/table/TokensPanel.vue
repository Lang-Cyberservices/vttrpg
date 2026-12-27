<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import {
  TOKEN_DISPLAYS,
  TOKEN_LAYERS,
  type TokenDisplay,
  type TokenDto,
  type TokenLayer,
} from '@vttrpg/shared';
import { uploadAsset } from '../../api/assets.js';
import { useLocalized } from '../../composables/localized.js';
import { useTableStore } from '../../stores/table.js';

const props = defineProps<{ campaignId: number; viewCenter: () => { x: number; y: number } }>();
const { t } = useI18n();
const table = useTableStore();

const error = ref('');
const busy = ref(false);
const players = computed(() => table.members.filter((m) => m.role !== 'observer'));
const L = useLocalized();
/** Barras possíveis: recursos do tipo do ator escolhido para o token. */
const resources = computed(() => {
  const actor = edit.value.actorId ? table.actorsById.get(edit.value.actorId) : undefined;
  return table.actorType(actor?.type)?.fields.filter((f) => f.type === 'resource') ?? [];
});

async function run(fn: () => Promise<unknown>): Promise<void> {
  error.value = '';
  try {
    await fn();
  } catch (err) {
    error.value = err instanceof Error ? err.message : String(err);
  }
}

// ---------- Novo token (mestre) ----------
const draft = ref({
  name: '',
  color: '#7c3aed',
  size: 1,
  layer: 'tokens' as TokenLayer,
  controlledBy: [] as number[],
});
const draftFile = ref<File | null>(null);

async function create(): Promise<void> {
  busy.value = true;
  await run(async () => {
    const grid = table.scene?.gridSize ?? 70;
    const imageAssetId = draftFile.value
      ? (await uploadAsset(props.campaignId, draftFile.value)).id
      : null;
    const c = props.viewCenter();
    const size = draft.value.size;
    const free = table.scene?.gridType === 'none';
    // Na mesa o token é um cartão em pé (retrato).
    const tall = table.isTheater ? 4 / 3 : 1;
    const place = (v: number, side: number) =>
      Math.max(0, free ? Math.round(v - side / 2) : Math.round((v - side / 2) / grid) * grid);
    await table.createToken({
      name: draft.value.name,
      color: draft.value.color,
      width: size,
      height: size * tall,
      layer: draft.value.layer,
      controlledBy: draft.value.controlledBy,
      imageAssetId,
      // No centro da tela, encaixado na grade (se houver).
      x: place(c.x, size * grid),
      y: place(c.y, size * tall * grid),
    });
    draft.value.name = '';
    draft.value.controlledBy = [];
    draftFile.value = null;
  });
  busy.value = false;
}

// ---------- Handouts (imagens soltas na mesa) ----------
const handoutName = ref('');
const handoutFile = ref<File | null>(null);
const handoutInput = ref<HTMLInputElement | null>(null);

async function createHandout(): Promise<void> {
  const file = handoutFile.value;
  if (!file) return;
  busy.value = true;
  await run(async () => {
    const asset = await uploadAsset(props.campaignId, file);
    const name = handoutName.value.trim() || file.name.replace(/\.[^.]+$/, '').slice(0, 100);
    await table.createHandout(asset, name || '?', props.viewCenter());
    handoutName.value = '';
    handoutFile.value = null;
    if (handoutInput.value) handoutInput.value.value = '';
  });
  busy.value = false;
}

const selectedHandout = computed(() =>
  table.selectedToken?.kind === 'handout' ? table.selectedToken : null,
);

function showHandout(): void {
  const tok = selectedHandout.value;
  if (!tok?.imageAssetId) return;
  void run(() => table.showToAll({ imageAssetId: tok.imageAssetId!, title: tok.name }));
}

function enlargeHandout(): void {
  const tok = selectedHandout.value;
  if (!tok?.imageAssetId || !tok.imageUrl) return;
  table.enlarge({ imageAssetId: tok.imageAssetId, imageUrl: tok.imageUrl, title: tok.name });
}

// ---------- Token selecionado ----------
const edit = ref({
  name: '',
  color: '#000000',
  size: 1,
  layer: 'tokens' as TokenLayer,
  controlledBy: [] as number[],
  actorId: null as number | null,
  actorLink: false,
  bar1: null as string | null,
  bar2: null as string | null,
  floorId: 0,
  visionEnabled: false,
  /** Visão no escuro; vazio = nenhuma. */
  visionRange: '' as number | '',
  lightOn: false,
  lightBright: 0,
  lightDim: 0,
  lightColor: '#ffd27f',
  displayName: 'always' as TokenDisplay,
  displayBars: 'always' as TokenDisplay,
  displayEffects: 'always' as TokenDisplay,
});
const units = computed(() => table.scene?.gridUnits ?? '');
watch(
  () => table.selectedToken,
  (tok) => {
    if (!tok) return;
    const cell = table.scene?.gridDistance ?? 1.5;
    edit.value = {
      floorId: tok.floorId,
      visionEnabled: tok.vision.enabled,
      visionRange: tok.vision.range ?? '',
      lightOn: tok.light !== null,
      lightBright: tok.light?.bright ?? cell * 4,
      lightDim: tok.light?.dim ?? cell * 8,
      lightColor: tok.light?.color ?? '#ffd27f',
      displayName: tok.displayName,
      displayBars: tok.displayBars,
      displayEffects: tok.displayEffects,
      name: tok.name,
      color: tok.color,
      size: tok.width,
      layer: tok.layer,
      controlledBy: [...tok.controlledBy],
      actorId: tok.actorId,
      actorLink: tok.actorLink,
      bar1: tok.bar1,
      bar2: tok.bar2,
    };
  },
  { immediate: true },
);

function save(): Promise<void> {
  const tok = table.selectedToken;
  if (!tok) return Promise.resolve();
  const e = edit.value;
  // O tamanho muda a largura; a altura acompanha a proporção (cartões e handouts).
  const ratio = tok.width > 0 ? tok.height / tok.width : 1;
  const height = Math.min(30, Math.max(0.25, Math.round(e.size * ratio * 100) / 100));
  return run(() =>
    table.updateToken(tok.id, {
      name: e.name,
      color: e.color,
      width: e.size,
      height,
      layer: e.layer,
      controlledBy: e.controlledBy,
      actorId: e.actorId,
      actorLink: e.actorLink,
      bar1: e.bar1,
      bar2: e.bar2,
      floorId: e.floorId,
      vision: {
        enabled: e.visionEnabled,
        range: e.visionRange === '' ? null : Number(e.visionRange),
      },
      light: e.lightOn
        ? {
            bright: e.lightBright,
            dim: Math.max(e.lightDim, e.lightBright),
            color: e.lightColor,
            alpha: tok.light?.alpha ?? 0.25,
          }
        : null,
      displayName: e.displayName,
      displayBars: e.displayBars,
      displayEffects: e.displayEffects,
    }),
  );
}

function select(tok: TokenDto): void {
  table.selectedTokenId = tok.id;
  if (tok.floorId !== table.floor?.id) table.setFloor(tok.floorId);
}

function toggleViewAs(): void {
  const tok = table.selectedToken;
  if (!tok) return;
  table.viewAsTokenId = table.viewAsTokenId === tok.id ? null : tok.id;
}

async function replaceImage(ev: Event): Promise<void> {
  const tok = table.selectedToken;
  const file = (ev.target as HTMLInputElement).files?.[0];
  if (!tok || !file) return;
  busy.value = true;
  await run(async () => {
    const asset = await uploadAsset(props.campaignId, file);
    await table.updateToken(tok.id, { imageAssetId: asset.id });
  });
  busy.value = false;
}

function remove(): void {
  const tok = table.selectedToken;
  if (tok && confirm(t('common.confirmDelete'))) void run(() => table.deleteToken(tok.id));
}

const visibleTokens = computed(() =>
  table.isGm ? table.tokens : table.tokens.filter((tok) => table.canMove(tok)),
);

function openSheet(): void {
  const tok = table.selectedToken;
  if (tok && !table.openTokenSheet(tok)) error.value = t('game.sheet.hidden');
}
</script>

<template>
  <div class="tokens">
    <p v-if="error" class="status error small" role="alert">{{ error }}</p>

    <ul class="list">
      <li
        v-for="tok in visibleTokens"
        :key="tok.id"
        class="row clickable"
        :class="{ current: tok.id === table.selectedTokenId }"
        @click="select(tok)"
      >
        <span v-if="tok.kind === 'handout'" aria-hidden="true">🖼️</span>
        <span v-else class="swatch" :style="{ background: tok.color }" />
        <span class="grow">{{ tok.name }}</span>
        <span v-if="(table.scene?.floors.length ?? 0) > 1" class="muted small">
          {{ table.scene?.floors.find((f) => f.id === tok.floorId)?.name }}
        </span>
        <span class="muted small">{{ t(`game.tokens.layers.${tok.layer}`) }}</span>
      </li>
    </ul>

    <button v-if="table.selectedToken?.actorId" type="button" class="secondary" @click="openSheet">
      {{ t('game.tokens.openSheet') }}
    </button>

    <div v-if="selectedHandout" class="row">
      <button type="button" class="secondary grow" @click="enlargeHandout">
        🔍 {{ t('game.theater.enlarge') }}
      </button>
      <button
        v-if="table.isGm"
        type="button"
        class="grow"
        :disabled="table.readOnly"
        @click="showHandout"
      >
        📣 {{ t('game.theater.showToAll') }}
      </button>
    </div>

    <template v-if="table.isGm">
      <section v-if="table.selectedToken" class="card-lite">
        <h3 class="row">
          <span class="grow">{{ t('game.tokens.selected') }}</span>
          <button
            v-if="table.scene?.vision.enabled"
            type="button"
            class="secondary small-btn"
            :class="{ active: table.viewAsTokenId === table.selectedToken.id }"
            :aria-pressed="table.viewAsTokenId === table.selectedToken.id"
            :title="t('game.vision.viewAsHint')"
            @click="toggleViewAs"
          >
            👁 {{ t('game.vision.viewAs') }}
          </button>
        </h3>
        <form class="stack" @submit.prevent="save">
          <label>
            {{ t('game.tokens.name') }}
            <input v-model="edit.name" maxlength="100" required />
          </label>
          <div class="grid-2">
            <label>
              {{ t('game.tokens.color') }}
              <input v-model="edit.color" type="color" />
            </label>
            <label>
              {{ t('game.tokens.size') }}
              <input v-model.number="edit.size" type="number" min="0.25" max="30" step="0.25" />
            </label>
          </div>
          <label>
            {{ t('game.tokens.layer') }}
            <select v-model="edit.layer">
              <option v-for="l in TOKEN_LAYERS" :key="l" :value="l">
                {{ t(`game.tokens.layers.${l}`) }}
              </option>
            </select>
          </label>
          <template v-if="!selectedHandout">
            <label>
              {{ t('game.tokens.actor') }}
              <select v-model="edit.actorId">
                <option :value="null">{{ t('common.none') }}</option>
                <option v-for="a in table.actors" :key="a.id" :value="a.id">{{ a.name }}</option>
              </select>
            </label>
            <template v-if="edit.actorId">
              <label class="check">
                <input v-model="edit.actorLink" type="checkbox" />
                {{ t('game.tokens.actorLink') }}
              </label>
              <div class="grid-2">
                <label>
                  {{ t('game.tokens.bar1') }}
                  <select v-model="edit.bar1">
                    <option :value="null">{{ t('common.none') }}</option>
                    <option v-for="f in resources" :key="f.key" :value="f.key">
                      {{ L(f.label) }}
                    </option>
                  </select>
                </label>
                <label>
                  {{ t('game.tokens.bar2') }}
                  <select v-model="edit.bar2">
                    <option :value="null">{{ t('common.none') }}</option>
                    <option v-for="f in resources" :key="f.key" :value="f.key">
                      {{ L(f.label) }}
                    </option>
                  </select>
                </label>
              </div>
            </template>
            <label v-if="(table.scene?.floors.length ?? 0) > 1">
              {{ t('game.floors.floor') }}
              <select v-model="edit.floorId">
                <option v-for="f in table.scene?.floors" :key="f.id" :value="f.id">
                  {{ f.name }}
                </option>
              </select>
            </label>
            <fieldset>
              <legend>{{ t('game.vision.tokenVision') }}</legend>
              <label class="check">
                <input v-model="edit.visionEnabled" type="checkbox" />
                {{ t('game.vision.hasVision') }}
              </label>
              <label>
                {{ t('game.vision.darkvision', { units }) }}
                <input
                  v-model.number="edit.visionRange"
                  type="number"
                  min="0"
                  step="0.5"
                  :placeholder="t('common.none')"
                  :disabled="!edit.visionEnabled"
                />
              </label>
            </fieldset>
            <fieldset>
              <legend>{{ t('game.vision.tokenLight') }}</legend>
              <label class="check">
                <input v-model="edit.lightOn" type="checkbox" />
                {{ t('game.vision.carriesLight') }}
              </label>
              <div v-if="edit.lightOn" class="grid-2">
                <label>
                  {{ t('game.vision.bright', { units }) }}
                  <input v-model.number="edit.lightBright" type="number" min="0" step="0.5" />
                </label>
                <label>
                  {{ t('game.vision.dim', { units }) }}
                  <input v-model.number="edit.lightDim" type="number" min="0" step="0.5" />
                </label>
                <label>
                  {{ t('game.vision.color') }}
                  <input v-model="edit.lightColor" type="color" />
                </label>
              </div>
            </fieldset>
            <div class="grid-2">
              <label>
                {{ t('game.tokens.displayName') }}
                <select v-model="edit.displayName">
                  <option v-for="d in TOKEN_DISPLAYS" :key="d" :value="d">
                    {{ t(`game.tokens.displays.${d}`) }}
                  </option>
                </select>
              </label>
              <label>
                {{ t('game.tokens.displayBars') }}
                <select v-model="edit.displayBars">
                  <option v-for="d in TOKEN_DISPLAYS" :key="d" :value="d">
                    {{ t(`game.tokens.displays.${d}`) }}
                  </option>
                </select>
              </label>
              <label>
                {{ t('game.tokens.displayEffects') }}
                <select v-model="edit.displayEffects">
                  <option v-for="d in TOKEN_DISPLAYS" :key="d" :value="d">
                    {{ t(`game.tokens.displays.${d}`) }}
                  </option>
                </select>
              </label>
            </div>
          </template>
          <fieldset>
            <legend>{{ t('game.tokens.controlledBy') }}</legend>
            <label v-for="m in players" :key="m.userId" class="check">
              <input v-model="edit.controlledBy" type="checkbox" :value="m.userId" />
              {{ m.displayName }}
            </label>
          </fieldset>
          <label>
            {{ t('game.tokens.image') }}
            <input
              type="file"
              accept="image/png,image/jpeg,image/webp,image/gif"
              :disabled="busy"
              @change="replaceImage"
            />
          </label>
          <div class="row">
            <button type="submit" class="grow" :disabled="table.readOnly">
              {{ t('common.save') }}
            </button>
            <button type="button" class="danger" :disabled="table.readOnly" @click="remove">
              {{ t('common.delete') }}
            </button>
          </div>
        </form>
      </section>
      <p v-else class="muted small">{{ t('game.tokens.noneSelected') }}</p>

      <details :open="table.isTheater">
        <summary>🖼️ {{ t('game.theater.newHandout') }}</summary>
        <form v-if="table.scene" class="stack" @submit.prevent="createHandout">
          <label>
            {{ t('game.tokens.image') }}
            <input
              ref="handoutInput"
              type="file"
              accept="image/png,image/jpeg,image/webp,image/gif"
              required
              @change="handoutFile = ($event.target as HTMLInputElement).files?.[0] ?? null"
            />
          </label>
          <label>
            {{ t('game.theater.caption') }} <span class="muted">({{ t('common.optional') }})</span>
            <input v-model="handoutName" maxlength="100" />
          </label>
          <p class="muted small">{{ t('game.theater.handoutHint') }}</p>
          <button type="submit" :disabled="busy || table.readOnly || !handoutFile">
            {{ t('common.create') }}
          </button>
        </form>
      </details>

      <details :open="table.tokens.length === 0">
        <summary>{{ t('game.tokens.new') }}</summary>
        <form v-if="table.scene" class="stack" @submit.prevent="create">
          <label>
            {{ t('game.tokens.name') }}
            <input v-model="draft.name" maxlength="100" required />
          </label>
          <div class="grid-2">
            <label>
              {{ t('game.tokens.color') }}
              <input v-model="draft.color" type="color" />
            </label>
            <label>
              {{ t('game.tokens.size') }}
              <input v-model.number="draft.size" type="number" min="0.25" max="30" step="0.25" />
            </label>
          </div>
          <label>
            {{ t('game.tokens.layer') }}
            <select v-model="draft.layer">
              <option v-for="l in TOKEN_LAYERS" :key="l" :value="l">
                {{ t(`game.tokens.layers.${l}`) }}
              </option>
            </select>
          </label>
          <fieldset>
            <legend>{{ t('game.tokens.controlledBy') }}</legend>
            <label v-for="m in players" :key="m.userId" class="check">
              <input v-model="draft.controlledBy" type="checkbox" :value="m.userId" />
              {{ m.displayName }}
            </label>
          </fieldset>
          <label>
            {{ t('game.tokens.image') }} <span class="muted">({{ t('common.optional') }})</span>
            <input
              type="file"
              accept="image/png,image/jpeg,image/webp,image/gif"
              @change="draftFile = ($event.target as HTMLInputElement).files?.[0] ?? null"
            />
          </label>
          <p class="muted small">{{ t('game.tokens.placeHint') }}</p>
          <button type="submit" :disabled="busy || table.readOnly">{{ t('common.create') }}</button>
        </form>
      </details>
    </template>
  </div>
</template>

<style scoped>
.tokens {
  padding: 0.5rem 0.9rem 1rem;
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 0.75rem;
}
input[type='file'] {
  max-width: 100%;
}
.clickable {
  cursor: pointer;
}
.current {
  font-weight: 600;
}
.swatch {
  width: 0.9rem;
  height: 0.9rem;
  border-radius: 50%;
}
.card-lite h3 {
  margin: 0 0 0.5rem;
  font-size: 1rem;
}
.small-btn {
  padding: 0.2rem 0.5rem;
  font-size: 0.8rem;
  font-weight: 400;
}
.small-btn.active {
  background: var(--accent);
  color: #fff;
}
summary {
  cursor: pointer;
  font-weight: 600;
  margin-bottom: 0.5rem;
}
fieldset {
  border: 1px solid var(--border);
  border-radius: 8px;
  padding: 0.35rem 0.6rem;
  display: grid;
  gap: 0.2rem;
}
legend {
  font-size: 0.85rem;
}
.check {
  display: flex !important;
  align-items: center;
  gap: 0.5rem;
}
.grid-2 {
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 0.5rem;
}
/* Campos sem largura intrínseca: ocupam a coluna e encolhem com a barra. */
.grid-2 input,
.grid-2 select {
  width: 100%;
  min-width: 0;
}
input[type='color'] {
  padding: 0.1rem;
  height: 2.1rem;
}
</style>
