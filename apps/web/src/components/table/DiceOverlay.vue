<script setup lang="ts">
import { userColor } from '@vttrpg/shared';
import { onBeforeUnmount, onMounted, ref } from 'vue';
import { diceAnimation } from '../../composables/dice-animation.js';
import { planRoll } from '../../dice3d/plan.js';
import { useTableStore } from '../../stores/table.js';
import type { DiceScene } from '../../dice3d/DiceScene.js';

const table = useTableStore();
const host = ref<HTMLElement | null>(null);
let scene: DiceScene | null = null;
/** Carregamento do three.js em andamento (só na primeira rolagem). */
let loading: Promise<DiceScene | null> | null = null;
/** WebGL indisponível: desiste de vez, o chat continua mostrando tudo. */
let broken = false;
let observer: ResizeObserver | null = null;
let stop: (() => void) | null = null;

function ensureScene(): Promise<DiceScene | null> {
  if (scene) return Promise.resolve(scene);
  loading ??= import('../../dice3d/DiceScene.js')
    .then(({ DiceScene }) => {
      if (!host.value) return null;
      scene = new DiceScene(host.value);
      observer = new ResizeObserver(() => scene?.resize());
      observer.observe(host.value);
      return scene;
    })
    .catch((err: unknown) => {
      broken = true;
      console.warn('Animação dos dados indisponível:', err);
      return null;
    });
  return loading;
}

onMounted(() => {
  stop = table.onRoll((message) => {
    if (!diceAnimation.value || broken || document.hidden || !message.roll) return;
    const plan = planRoll(message.roll);
    if (!plan.dice.length) return;
    void ensureScene().then((s) => s?.enqueue(plan.dice, userColor(message.authorId)));
  });
});

onBeforeUnmount(() => {
  stop?.();
  observer?.disconnect();
  scene?.dispose();
  scene = null;
});
</script>

<template>
  <div ref="host" class="dice-overlay" aria-hidden="true" />
</template>

<style scoped>
.dice-overlay {
  position: absolute;
  inset: 0;
  pointer-events: none;
  overflow: hidden;
  z-index: 4;
}
</style>
