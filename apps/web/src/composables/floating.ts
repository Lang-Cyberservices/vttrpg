import { ref } from 'vue';

/** Janela clicada por último fica por cima (fichas e documentos dividem a pilha). */
let zCounter = 20;

/** Posição, arrasto pelo cabeçalho e empilhamento de uma janela flutuante. */
export function useFloatingWindow(start: { x: number; y: number }) {
  const pos = ref({ ...start });
  const z = ref(++zCounter);
  let drag: { dx: number; dy: number } | null = null;

  function front(): void {
    z.value = ++zCounter;
  }
  function startDrag(e: PointerEvent): void {
    if ((e.target as HTMLElement).closest('button, input, select, textarea, a')) return;
    drag = { dx: e.clientX - pos.value.x, dy: e.clientY - pos.value.y };
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  }
  function onDrag(e: PointerEvent): void {
    if (!drag) return;
    pos.value = {
      x: Math.max(0, Math.min(window.innerWidth - 120, e.clientX - drag.dx)),
      y: Math.max(0, Math.min(window.innerHeight - 60, e.clientY - drag.dy)),
    };
  }
  function endDrag(): void {
    drag = null;
  }
  return { pos, z, front, startDrag, onDrag, endDrag };
}
