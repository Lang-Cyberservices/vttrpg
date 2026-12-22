// Conta 20 e 1 naturais em d20 mantidos, só em rolagens públicas
// (rolagens secretas não podem aparecer num painel que todos veem).
vtt.on('roll.made', async (e) => {
  if (e.visibility !== 'public') return;
  const d20 = e.dice.filter((d) => d.faces === 20 && d.kept);
  const crits = d20.filter((d) => d.value === 20).length;
  const fumbles = d20.filter((d) => d.value === 1).length;
  if (!crits && !fumbles) return;
  const board = (await vtt.store.get('placar')) || {};
  const row = board[e.authorName] || { crits: 0, fumbles: 0 };
  row.crits += crits;
  row.fumbles += fumbles;
  board[e.authorName] = row;
  await vtt.store.set('placar', board);
});
