<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted } from 'vue';
import { useI18n } from 'vue-i18n';
import { useTableStore } from '../../stores/table.js';

/** Imagem em destaque: a que o mestre mostrou a todos, ou um handout ampliado. */
const { t } = useI18n();
const table = useTableStore();

const image = computed(() => table.spotlight);
/** É o destaque que o mestre mostrou a todos (não uma ampliação local). */
const shared = computed(
  () =>
    !!image.value &&
    !!table.scene?.spotlight &&
    image.value.imageAssetId === table.scene.spotlight.imageAssetId &&
    image.value.title === table.scene.spotlight.title,
);

function closeForAll(): void {
  void table.showToAll(null).catch((e: Error) => table.flash(e.message));
}

function onKey(e: KeyboardEvent): void {
  if (e.key === 'Escape' && image.value) table.closeSpotlight();
}
onMounted(() => window.addEventListener('keydown', onKey));
onBeforeUnmount(() => window.removeEventListener('keydown', onKey));
</script>

<template>
  <div
    v-if="image"
    class="spotlight"
    role="dialog"
    aria-modal="true"
    :aria-label="image.title || t('game.theater.spotlight')"
    @click.self="table.closeSpotlight()"
  >
    <figure>
      <img :src="image.imageUrl" :alt="image.title" />
      <figcaption v-if="image.title">{{ image.title }}</figcaption>
    </figure>
    <div class="actions">
      <span v-if="shared" class="tag">{{ t('game.theater.shownToAll') }}</span>
      <button
        v-if="shared && table.isGm && !table.readOnly"
        type="button"
        class="secondary"
        @click="closeForAll"
      >
        {{ t('game.theater.closeForAll') }}
      </button>
      <button type="button" @click="table.closeSpotlight()">{{ t('common.close') }}</button>
    </div>
  </div>
</template>

<style scoped>
.spotlight {
  position: absolute;
  inset: 0;
  z-index: 30;
  display: grid;
  grid-template-rows: minmax(0, 1fr) auto;
  justify-items: center;
  gap: 0.75rem;
  padding: 2rem 1.5rem 1.25rem;
  background: rgb(8 6 12 / 0.82);
  backdrop-filter: blur(2px);
}
figure {
  margin: 0;
  min-height: 0;
  height: 100%;
  width: 100%;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 0.6rem;
  pointer-events: none;
}
img {
  min-height: 0;
  max-width: 100%;
  max-height: calc(100% - 2.5rem);
  object-fit: contain;
  border: 10px solid #f3ead7;
  border-radius: 2px;
  box-shadow: 0 18px 50px rgb(0 0 0 / 0.7);
  background: #f3ead7;
}
figcaption {
  color: #f5e6c8;
  font-size: 1.2rem;
  font-style: italic;
  text-align: center;
}
.actions {
  display: flex;
  align-items: center;
  gap: 0.5rem;
}
.tag {
  font-size: 0.8rem;
  padding: 0.15rem 0.5rem;
  border-radius: 999px;
  background: var(--accent);
  color: #fff;
}
</style>
