/**
 * Ponte entre a mesa e o painel de um módulo (iframe `sandbox="allow-scripts"`,
 * origem opaca). O painel não tem cookie nem rede: cada `vtt:call` chega aqui,
 * é conferido contra a API pública e as capacidades aprovadas, e só então vira
 * uma operação da mesa, com as permissões de quem está vendo o painel.
 */
import {
  PUBLIC_API,
  isPublicApiName,
  type ActiveModuleDto,
  type ModulePanel,
} from '@vttrpg/shared';
import type { PanelEvent } from '../stores/modules.js';

export interface BridgeHost {
  request<T>(event: string, payload: unknown): Promise<T>;
  context(): Record<string, unknown>;
  onEvent(fn: (e: PanelEvent) => void): () => void;
}

const MAX_PENDING = 20;

export function connectBridge(
  frame: HTMLIFrameElement,
  mod: ActiveModuleDto,
  panel: Pick<ModulePanel, 'id'>,
  host: BridgeHost,
): { sendContext(): void; dispose(): void } {
  let pending = 0;
  const granted = new Set(mod.granted);
  const post = (msg: unknown) => frame.contentWindow?.postMessage(msg, '*');
  const sendContext = () =>
    post({
      type: 'vtt:context',
      context: { ...host.context(), moduleId: mod.id, panelId: panel.id, granted: mod.granted },
    });

  async function call(name: string, data: unknown): Promise<unknown> {
    if (name === 'store.get' || name === 'store.set') {
      if (!granted.has('store')) throw new Error("O módulo não tem a capacidade 'store'");
      const d = (data ?? {}) as { key?: unknown; value?: unknown };
      return host.request(name === 'store.get' ? 'module:storeGet' : 'module:storeSet', {
        moduleId: mod.id,
        key: d.key,
        value: d.value ?? null,
      });
    }
    if (!isPublicApiName(name)) throw new Error(`'${name}' não faz parte da API pública`);
    const entry = PUBLIC_API[name];
    if (!granted.has(entry.capability)) {
      throw new Error(`O módulo não tem a capacidade '${entry.capability}'`);
    }
    return host.request(entry.op, data ?? {});
  }

  const onMessage = (ev: MessageEvent) => {
    // Só o próprio iframe; a origem dele é opaca ("null").
    if (ev.source !== frame.contentWindow) return;
    const m = ev.data as { type?: unknown; id?: unknown; name?: unknown; data?: unknown };
    if (!m || typeof m !== 'object') return;
    if (m.type === 'vtt:hello') {
      sendContext();
      return;
    }
    if (m.type !== 'vtt:call' || typeof m.id !== 'number' || typeof m.name !== 'string') return;
    const id = m.id;
    if (pending >= MAX_PENDING) {
      post({ type: 'vtt:result', id, ok: false, error: 'Chamadas demais ao mesmo tempo' });
      return;
    }
    pending++;
    call(m.name, m.data)
      .then(
        (data) =>
          post({
            type: 'vtt:result',
            id,
            ok: true,
            data: JSON.parse(JSON.stringify(data ?? null)),
          }),
        (err: unknown) =>
          post({
            type: 'vtt:result',
            id,
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          }),
      )
      .finally(() => pending--);
  };
  window.addEventListener('message', onMessage);
  const off = host.onEvent((e) => {
    if (e.moduleId && e.moduleId !== mod.id) return;
    post({ type: 'vtt:event', name: e.name, data: JSON.parse(JSON.stringify(e.data ?? null)) });
  });

  return {
    sendContext,
    dispose() {
      window.removeEventListener('message', onMessage);
      off();
    },
  };
}
