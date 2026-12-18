export default {
  app: {
    title: 'VTT RPG',
    tagline: 'Mesa virtual de RPG modular e independente de sistema.',
  },
  nav: { home: 'Início', language: 'Idioma' },
  health: {
    title: 'Estado do servidor',
    loading: 'Verificando…',
    ok: 'Tudo funcionando',
    degraded: 'Servidor com problemas',
    unreachable: 'Servidor inacessível',
    version: 'Versão {version}',
    uptime: 'No ar há {seconds}s',
    check: '{name}: {status}',
    retry: 'Verificar de novo',
  },
  dice: {
    title: 'Rolagem de teste',
    hint: 'Prévia local, apenas para testar o motor. Rolagens oficiais serão feitas no servidor.',
    placeholder: 'ex.: 4d6kh3 + 2',
    roll: 'Rolar',
    total: 'Total',
  },
};
