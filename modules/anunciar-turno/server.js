// Anuncia de quem é a vez. Roda isolado no servidor: só tem `vtt` e `console`.
vtt.on('combat.turn', async (e) => {
  // Combatente oculto ou na camada do mestre: não revela quem é.
  if (!e.name || e.hidden) return;
  const text = String(vtt.settings.mensagem || 'É a vez de {nome}.')
    .replaceAll('{nome}', e.name)
    .replaceAll('{rodada}', String(e.round));
  await vtt.api('chat.send', { text });

  const hook = String(vtt.settings.webhook || '');
  if (hook.startsWith('https://discord.com/api/webhooks/')) {
    const res = await vtt.net.fetch(hook, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ content: text }),
    });
    if (res.status >= 300) console.warn('Discord respondeu', res.status);
  }
});
