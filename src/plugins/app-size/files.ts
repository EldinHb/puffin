// The panel of the played plugin App size, drawn with the kit: plain HTML and JavaScript, as any plugin has it.

export const page = `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<title>App size</title>
<link rel="stylesheet" href="puffin/kit.css">
<script type="module" src="puffin/kit.js"></script>
<script type="module" src="size.js"></script>
<h1>App size</h1>
<p-tabs value="files" aria-label="What to show">
  <button value="files">Files</button>
  <button value="time">Through time</button>
</p-tabs>
<p-card>
  <h2 id="what"></h2>
  <p-chart id="chart"></p-chart>
</p-card>
<p-row>
  <button class="main" id="copy"><p-icon name="content_copy"></p-icon>Copy the total</button>
  <small id="total"></small>
</p-row>
</html>
`;

/** Without a screen: a line at the reply box, and a command. */
export const code = `const total = '412 kB in all';
let isShown = true;
const show = () => puffin.call('puffin', 'show', { slot: 'total', value: isShown ? { text: total, icon: 'bar_chart' } : null });
puffin.on('toggle', () => {
  isShown = !isShown;
  return show();
});
await show();
`;

export const script = `const FILES = [['editor.js', 212000], ['app.js', 104000], ['fonts.woff2', 71000], ['styles.css', 24600], ['icons.svg', 412]];
const WEEKS = [['1 Dec', 371000], ['8 Dec', 380000], ['15 Dec', 398000], ['22 Dec', 412012]];
const at = (id) => document.getElementById(id);
const tabs = document.querySelector('p-tabs');
let chosen = { unit: 'kB', small: false };

function show() {
  const by = chosen.unit === 'MB' ? 1e6 : 1e3;
  const isTime = tabs.value === 'time';
  const rows = isTime ? WEEKS : FILES.filter(([, size]) => chosen.small || size >= 1000);
  at('what').textContent = isTime ? 'All files, each week' : 'The largest files';
  at('chart').setAttribute('kind', isTime ? 'line' : 'bars');
  at('chart').setAttribute('unit', chosen.unit);
  at('chart').setAttribute('label', at('what').textContent);
  at('chart').data = rows.map(([name, size]) => ({ name, value: size / by }));
  at('total').textContent = (FILES.reduce((sum, [, size]) => sum + size, 0) / by).toFixed(2) + ' ' + chosen.unit + ' in all';
}
tabs.addEventListener('change', show);
at('copy').addEventListener('click', () => puffin.call('puffin', 'copy', { text: at('total').textContent }));
puffin.watch('puffin', 'settings', {}, ({ values }) => {
  chosen = { ...chosen, ...values };
  show();
});
show();
`;
