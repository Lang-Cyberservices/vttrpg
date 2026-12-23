import { ref, watch } from 'vue';

const KEY = 'vttrpg.diceAnimation';

function initial(): boolean {
  const saved = localStorage.getItem(KEY);
  if (saved !== null) return saved === '1';
  // Quem pediu menos movimento no sistema começa sem animação.
  return !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
}

/** Preferência local (por navegador) de mostrar a animação 3D dos dados. */
export const diceAnimation = ref(initial());
watch(diceAnimation, (on) => localStorage.setItem(KEY, on ? '1' : '0'));
