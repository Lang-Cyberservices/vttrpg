// Lembra todos de rolar iniciativa quando um combate começa.
// Este módulo só existe no catálogo de desenvolvimento: serve para testar a
// instalação pela página de Administração.
vtt.on('combat.started', async () => {
  const text = String(vtt.settings.mensagem || 'O combate começou: rolem iniciativa!');
  await vtt.api('chat.send', { text });
});
