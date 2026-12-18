<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { TOKEN_LAYERS, type TokenLayer } from '@vttrpg/shared';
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
    await table.createToken({
      name: draft.value.name,
      color: draft.value.color,
      width: size,
      height: size,
      layer: draft.value.layer,
      controlledBy: draft.value.controlledBy,
      imageAssetId,
      // No centro da tela, encaixado na grade.
      x: Math.max(0, Math.round((c.x - (size * grid) / 2) / grid) * grid),
      y: Math.max(0, Math.round((c.y - (size * grid) / 2) / grid) * grid),
    });
    draft.value.name = '';
    draft.value.controlledBy = [];
    draftFile.value = null;
  });
  busy.value = false;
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
});
watch(
  () => table.selectedToken,
  (tok) => {
    if (!tok) return;
    edit.value = {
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
  return run(() =>
    table.updateToken(tok.id, {
      name: e.name,
      color: e.color,
      width: e.size,
      height: e.size,
      layer: e.layer,
      controlledBy: e.controlledBy,
      actorId: e.actorId,
      actorLink: e.actorLink,
      bar1: e.bar1,
      bar2: e.bar2,
    }),
  );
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
        @click="table.selectedTokenId = tok.id"
      >
        <span class="swatch" :style="{ background: tok.color }" />
        <span class="grow">{{ tok.name }}</span>
        <span class="muted small">{{ t(`game.tokens.layers.${tok.layer}`) }}</span>
      </li>
    </ul>

    <button v-if="table.selectedToken?.actorId" type="button" class="secondary" @click="openSheet">
      {{ t('game.tokens.openSheet') }}
    </button>

    <template v-if="table.isGm">
      <section v-if="table.selectedToken" class="card-lite">
        <h3>{{ t('game.tokens.selected') }}</h3>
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
  gap: 0.75rem;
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
  grid-template-columns: 1fr 1fr;
  gap: 0.5rem;
}
input[type='color'] {
  padding: 0.1rem;
  height: 2.1rem;
}
</style>
