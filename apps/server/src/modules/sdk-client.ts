/**
 * SDK dos painéis de módulo (iframe isolado), servido em `/sdk/vtt-client.js`.
 * O painel não tem cookie nem rede: fala com a mesa só por `postMessage`, e a
 * mesa confere cada chamada contra a API pública e as capacidades aprovadas.
 */
import { API_VERSION } from '@vttrpg/shared';

export const SDK_CLIENT_JS = `/* vttrpg client SDK, API ${API_VERSION} */
(() => {
  'use strict';
  const pending = new Map();
  const listeners = new Map();
  const waiting = [];
  let seq = 0;
  let context = null;
  const post = (msg) => window.parent.postMessage(msg, '*');
  const fire = (name, data) => {
    for (const fn of listeners.get(name) || []) {
      try { fn(data); } catch (err) { console.error(err); }
    }
  };
  window.addEventListener('message', (ev) => {
    if (ev.source !== window.parent) return;
    const m = ev.data;
    if (!m || typeof m !== 'object') return;
    if (m.type === 'vtt:result') {
      const p = pending.get(m.id);
      if (!p) return;
      pending.delete(m.id);
      if (m.ok) p.resolve(m.data); else p.reject(new Error(m.error || 'erro'));
    } else if (m.type === 'vtt:event') {
      fire(m.name, m.data);
    } else if (m.type === 'vtt:context') {
      context = Object.freeze(m.context);
      document.documentElement.dataset.theme = context.theme || 'dark';
      for (const fn of waiting.splice(0)) fn(context);
      fire('context', context);
    }
  });
  const call = (name, data) =>
    new Promise((resolve, reject) => {
      const id = ++seq;
      pending.set(id, { resolve, reject });
      post({ type: 'vtt:call', id, name: String(name), data: data === undefined ? {} : data });
    });
  window.vtt = Object.freeze({
    apiVersion: '${API_VERSION}',
    get context() { return context; },
    ready: () => new Promise((resolve) => (context ? resolve(context) : waiting.push(resolve))),
    call,
    on(name, fn) {
      if (typeof fn !== 'function') throw new TypeError('vtt.on(evento, função)');
      if (!listeners.has(name)) listeners.set(name, []);
      listeners.get(name).push(fn);
      return () => listeners.set(name, (listeners.get(name) || []).filter((f) => f !== fn));
    },
    store: Object.freeze({
      get: (key) => call('store.get', { key }).then((r) => r.value),
      set: (key, value) => call('store.set', { key, value }),
    }),
  });
  post({ type: 'vtt:hello' });
})();
`;
