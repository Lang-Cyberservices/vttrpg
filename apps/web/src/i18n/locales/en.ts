import type ptBR from './pt-BR.js';

const en: typeof ptBR = {
  app: {
    title: 'VTT RPG',
    tagline: 'A modular, system-agnostic virtual tabletop.',
  },
  nav: { home: 'Home', language: 'Language' },
  health: {
    title: 'Server status',
    loading: 'Checking…',
    ok: 'All systems go',
    degraded: 'Server has problems',
    unreachable: 'Server unreachable',
    version: 'Version {version}',
    uptime: 'Up for {seconds}s',
    check: '{name}: {status}',
    retry: 'Check again',
  },
  dice: {
    title: 'Test roll',
    hint: 'Local preview only, to try the engine. Official rolls will happen on the server.',
    placeholder: 'e.g. 4d6kh3 + 2',
    roll: 'Roll',
    total: 'Total',
  },
};

export default en;
