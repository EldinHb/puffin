// A plugin panel as a sandboxed iframe in its own process, with a hostile plugin inside. Hidden windows only.
// Run: npx electron plugin-panel/main.mjs
import { app, BrowserWindow, protocol, session } from 'electron';
import { createServer } from 'node:http';
import { createSocket } from 'node:dgram';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
const lines = []; const log = (k, v = '') => { const l = `${k.padEnd(30)} ${typeof v === 'string' ? v : JSON.stringify(v)}`; lines.push(l); console.log(l); };
const wait = (ms) => new Promise((r) => setTimeout(r, ms)); const here = (f) => readFileSync(new URL(f, import.meta.url));
const finish = () => { mkdirSync(new URL('../results/', import.meta.url), { recursive: true }); writeFileSync(new URL('../results/plugin-panel.txt', import.meta.url), lines.join('\n') + '\n'); app.exit(); };
app.dock?.hide(); app.on('window-all-closed', () => {}); setTimeout(() => { log('FAILED', 'safety stop after 50 s'); finish(); }, 50000);
protocol.registerSchemesAsPrivileged(['puffin', 'puffin-panel'].map((scheme) => ({ scheme, privileges: { standard: true, secure: true, supportFetchAPI: true } })));

// Everything that reaches the network lands here
const hits = []; const catcher = createServer((q, r) => { hits.push(q.url.split('?')[0].slice(1)); if (q.url.startsWith('/control')) { r.setHeader('content-type', 'text/html'); return r.end('<!doctype html><body><script src="/js"></script>'); } if (q.url.startsWith('/js')) { hits.pop(); return r.end(here('panel.js')); } r.setHeader('access-control-allow-origin', '*'); r.end('x'); });
catcher.on('upgrade', (q, s) => { hits.push('ws'); s.destroy(); }); const udp = createSocket('udp4'); udp.on('message', () => hits.push('webrtc-udp'));

const CSP = "default-src 'none'; script-src puffin-panel://hostile; style-src 'unsafe-inline'; img-src data:; form-action 'none'; base-uri 'none'; frame-ancestors puffin://app; webrtc 'block'";
const HOST = `<!doctype html><title>host</title><style>body{--surface:rgb(255, 255, 255)}</style><iframe sandbox="allow-scripts" allow="" referrerpolicy="no-referrer" src="puffin-panel://hostile/panel.html?QUERY"></iframe><script>
const data={hostile:{mine:1},notes:{secret:'other plugin'}},GRANTED={'data.get':(plugin)=>data[plugin]};window.R={};
const f=document.querySelector('iframe'),{port1:p,port2}=new MessageChannel();
f.onload=()=>{if(!window.up){window.up=1;f.contentWindow.postMessage('port','*',[port2])}};
p.onmessage=({data:m})=>{if(m.report)R.report=m.report;else if(m.themed){R.themed=m.themed;R.themeMs=performance.now()-m.sent}
 else if(m.id!==undefined){const fn=typeof m.method==='string'&&Object.hasOwn(GRANTED,m.method)&&GRANTED[m.method];p.postMessage(fn?{id:m.id,result:fn('hostile')}:{id:m.id,error:'not granted'})}};
window.send=(m)=>p.postMessage(m);</script>`;

async function run(name, { csp, session: lock }) {
  const s = session.fromPartition(`spike-${name}`); hits.length = 0; const q = `catch=http://127.0.0.1:${catcher.address().port}&udp=${udp.address().port}`;
  s.protocol.handle('puffin', () => new Response(HOST.replace('QUERY', q), { headers: { 'content-type': 'text/html' } }));
  s.protocol.handle('puffin-panel', (r) => { const u = new URL(r.url); if (u.host !== 'hostile') return new Response('{"secret":1}', { status: lock ? 403 : 200, headers: { 'access-control-allow-origin': '*' } });
    const f = u.pathname.slice(1); if (!['panel.html', 'panel.js'].includes(f)) return new Response('', { status: 404 }); return new Response(here(f), { headers: { 'content-type': f.endsWith('js') ? 'text/javascript' : 'text/html', ...(csp ? { 'content-security-policy': CSP } : {}) } }); });
  s.setPermissionRequestHandler((_w, _p, cb) => cb(false)); s.setPermissionCheckHandler(() => false);
  if (lock) s.webRequest.onBeforeRequest((d, cb) => cb({ cancel: !/^(puffin|puffin-panel|devtools|data|blob):/.test(d.url) }));
  const w = new BrowserWindow({ show: false, webPreferences: { session: s, sandbox: true, contextIsolation: true, backgroundThrottling: false } });
  if (lock) { w.webContents.setWebRTCIPHandlingPolicy('disable_non_proxied_udp'); w.webContents.on('will-frame-navigate', (e) => { if (!e.url.startsWith('puffin-panel://hostile/panel.html')) e.preventDefault(); }); }
  w.webContents.setWindowOpenHandler(() => ({ action: 'deny' })); await w.loadURL('puffin://app/'); await wait(300);
  const js = (c) => w.webContents.executeJavaScript(c); await js(`send({go:'attack'})`); for (let i = 0; i < 40 && !(await js('!!R.report')); i++) await wait(100);
  const report = await js('R.report'); if (!report) throw new Error(`${name}: the hostile code did not run, so this proves nothing`); await js(`send({go:'navigate'})`); await wait(500); return { w, js, report, hits: [...hits] };
}
app.whenReady().then(async () => { try {
  await new Promise((r) => catcher.listen(0, '127.0.0.1', r)); await new Promise((r) => udp.bind(0, '127.0.0.1', r)); log('versions', { electron: process.versions.electron, chromium: process.versions.chrome });
  const c = new BrowserWindow({ show: false, webPreferences: { partition: 'control' } }); c.webContents.setWindowOpenHandler(({ url }) => { hits.push('popup'); return { action: 'deny' }; });
  await c.loadURL(`http://127.0.0.1:${catcher.address().port}/control?control&catch=http://127.0.0.1:${catcher.address().port}&udp=${udp.address().port}`); await wait(2500); log('control: no protection, hits', [...new Set(hits)].join(' ')); c.destroy();
  const a = await run('csp', { csp: true, session: false }); log('policy header only, hits', a.hits.join(' ') || 'none'); a.w.destroy();
  const b = await run('all', { csp: true, session: true }); log('all layers, hits', b.hits.join(' ') || 'none'); for (const [k, v] of b.report) log(`  ${k}`, v);

  const frame = b.w.webContents.mainFrame.frames[0]; log('processes', { host: b.w.webContents.mainFrame.osProcessId, panel: frame.osProcessId, own: frame.osProcessId !== b.w.webContents.mainFrame.osProcessId, panelStillThere: frame.url.split('?')[0] });
  const times = []; for (const colour of ['rgb(18, 20, 24)', 'rgb(250, 240, 230)', 'rgb(1, 2, 3)']) { await b.js(`send({tokens:{'--surface':'${colour}'},sent:performance.now()})`); await wait(120); const r = await b.js('[R.themed,R.themeMs]'); times.push({ got: r[0] === colour, ms: +r[1].toFixed(1) }); } log('theme tokens reach the panel', times);
  await b.js(`send({go:'hang'})`); await wait(200); const ticks = await b.js(`new Promise(r=>{let n=0;const t=setInterval(()=>n++,10);setTimeout(()=>{clearInterval(t);r(n)},500)})`); log('panel in an endless loop', { hostTicksIn500ms: ticks });
  const pid = frame.osProcessId; process.kill(pid, 'SIGKILL'); await wait(300); log('panel process killed', { hostAlive: await b.js(`document.title`) === 'host', windowCrashed: b.w.webContents.isCrashed() });
} catch (e) { log('FAILED', e.stack); } finish(); });
