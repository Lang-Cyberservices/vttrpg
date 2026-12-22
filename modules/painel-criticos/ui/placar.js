const rows = document.getElementById('rows');
const empty = document.getElementById('empty');

function render(board) {
  const list = Object.entries(board || {}).sort((a, b) => b[1].crits - a[1].crits);
  rows.replaceChildren(
    ...list.map(([name, r]) => {
      const tr = document.createElement('tr');
      for (const [text, cls] of [
        [name, ''],
        [r.crits, 'crit'],
        [r.fumbles, 'fumble'],
      ]) {
        const td = document.createElement('td');
        td.textContent = String(text);
        if (cls) td.className = cls;
        tr.append(td);
      }
      return tr;
    }),
  );
  empty.hidden = list.length > 0;
}

const load = () => vtt.store.get('placar').then(render, (err) => console.error(err));

vtt.ready().then(load);
vtt.on('store.changed', (e) => {
  if (e.key === 'placar') load();
});
