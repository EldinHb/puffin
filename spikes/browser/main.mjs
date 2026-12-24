// One page, used by the user and by an agent at once. Also: can the native view live inside our panes?
// Shows an inactive window for a few seconds and closes it. Run: npx electron browser/main.mjs
import { app, BrowserWindow, WebContentsView, ipcMain } from 'electron';
import { createServer } from 'node:http';
import { writeFileSync, mkdirSync } from 'node:fs';
const lines = []; const log = (k, v = '') => { const l = `${k.padEnd(26)} ${typeof v === 'string' ? v : JSON.stringify(v)}`; lines.push(l); console.log(l); };
const out = new URL('../results/', import.meta.url).pathname; mkdirSync(out, { recursive: true });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const stat = (a) => { const s = [...a].sort((x, y) => x - y); return { n: s.length, median: +s[s.length >> 1].toFixed(1), p95: +s[Math.floor(s.length * 0.95)].toFixed(1), max: +s.at(-1).toFixed(1) }; };
app.dock?.hide(); app.on('window-all-closed', () => {});
setTimeout(() => { log('FAILED', 'safety stop after 50 s'); finish(); }, 50000);
const finish = () => { writeFileSync(out + 'browser.txt', lines.join('\n') + '\n'); app.exit(); };

const site = createServer((q, r) => { r.setHeader('content-type', 'text/html'); r.end(`<!doctype html><title>Garden planner</title><style>body{margin:0;font:16px system-ui;background:#0a7d32;color:#fff}main{padding:24px}button.share{padding:10px 18px;border:0;border-radius:8px;background:#fff;color:#0a7d32}</style>
<main><h1>My beds</h1><label>Bed name <input id="bed" data-testid="bed-name"></label> <button class="share" aria-label="Share this garden" onclick="document.title='shared:'+document.getElementById('bed').value">Share</button></main>
<script>addEventListener('resize',()=>console.log('resize '+innerWidth+' '+(performance.timeOrigin+performance.now())))</script>`); });
const shell = `<!doctype html><style>body{margin:0;background:#eef;font:14px system-ui}#ph{position:absolute;top:40px;height:440px;left:300px;width:560px;background:#f0f}
#menu{position:absolute;left:340px;top:80px;width:200px;height:120px;background:#ff0;z-index:99}webview{position:absolute;top:0;left:0;width:100%;height:100%}#ph.clip{border-radius:24px;overflow:hidden}</style>
<div id=ph></div><div id=menu hidden>Menu</div><script>const {ipcRenderer:i}=require('electron');const ph=document.getElementById('ph'),menu=document.getElementById('menu');
const now=()=>performance.timeOrigin+performance.now();
window.drag=()=>new Promise(done=>{let f=0;const sent=[];const step=()=>{if(f++===60)return done(sent);const w=560-f*4;ph.style.width=w+'px';sent.push([w,now()]);i.send('bounds',{x:300,y:40,width:w,height:440});requestAnimationFrame(step)};requestAnimationFrame(step)});</script>`;

app.whenReady().then(async () => { try {
  await new Promise((r) => site.listen(0, '127.0.0.1', r)); const url = `http://127.0.0.1:${site.address().port}/`;
  log('versions', { electron: process.versions.electron, chromium: process.versions.chrome });
  const win = new BrowserWindow({ width: 900, height: 520, show: false, webPreferences: { nodeIntegration: true, contextIsolation: false, webviewTag: true, backgroundThrottling: false } });
  win.webContents.on('will-attach-webview', (_e, prefs) => { delete prefs.preload; prefs.nodeIntegration = false; prefs.sandbox = true; prefs.contextIsolation = true; });
  await win.loadURL('data:text/html,' + encodeURIComponent(shell)); win.showInactive();
  const js = (c, w = win.webContents) => w.executeJavaScript(c);
  // This picture holds only the HTML page of the window. Native views are separate surfaces and are missing from it.
  const shoot = async (name) => { writeFileSync(`${out}browser-${name}.png`, (await win.webContents.capturePage()).toPNG()); log('picture of our HTML', `browser-${name}.png`); };

  const view = new WebContentsView({ webPreferences: { partition: 'persist:spike-browser', sandbox: true, backgroundThrottling: false } });
  win.contentView.addChildView(view); view.setBounds({ x: 300, y: 40, width: 560, height: 440 }); await view.webContents.loadURL(url);
  const page = view.webContents, dbg = page.debugger; dbg.attach('1.3'); const cdp = (m, p) => dbg.sendCommand(m, p);

  // 1. The user and the agent in one page
  page.focus(); await js(`document.getElementById('bed').focus()`, page); for (const c of 'Herbs') page.sendInputEvent({ type: 'char', keyCode: c }); await wait(150);
  await cdp('DOM.enable'); await cdp('Accessibility.enable'); await cdp('Overlay.enable'); await cdp('Runtime.enable');
  const tree = (await cdp('Accessibility.getFullAXTree')).nodes.filter((n) => !n.ignored && /button|textbox|heading/.test(n.role?.value)).map((n) => ({ role: n.role.value, name: n.name?.value, value: n.value?.value, node: n.backendDOMNodeId }));
  log('agent sees', tree);
  const box = async (id) => (await cdp('DOM.getBoxModel', { backendNodeId: id })).model.border; const mid = (b) => ({ x: (b[0] + b[4]) / 2, y: (b[1] + b[5]) / 2 });
  const share = tree.find((n) => n.role === 'button'); const p = mid(await box(share.node));
  for (const type of ['mousePressed', 'mouseReleased']) await cdp('Input.dispatchMouseEvent', { type, ...p, button: 'left', clickCount: 1 }); await wait(100);
  log('agent clicked Share', { title: page.getTitle(), meaning: 'the agent used the text the user had typed' });

  // 2. Point at an element: Chromium draws the highlight and reports the node
  const picked = new Promise((r) => dbg.on('message', (_e, m, a) => m === 'Overlay.inspectNodeRequested' && r(a.backendNodeId)));
  await cdp('Overlay.setInspectMode', { mode: 'searchForNode', highlightConfig: { showInfo: false, contentColor: { r: 80, g: 80, b: 255, a: 0.3 }, paddingColor: { r: 80, g: 80, b: 255, a: 0.3 }, borderColor: { r: 80, g: 80, b: 255, a: 1 } } });
  page.sendInputEvent({ type: 'mouseMove', ...p }); await wait(150); writeFileSync(out + 'browser-1-point.png', (await page.capturePage()).toPNG()); log('picture of the web page', 'browser-1-point.png');
  for (const type of ['mouseDown', 'mouseUp']) page.sendInputEvent({ type, ...p, button: 'left', clickCount: 1 });
  const node = await Promise.race([picked, wait(3000).then(() => null)]); await cdp('Overlay.setInspectMode', { mode: 'none', highlightConfig: {} });
  if (node) {
    const { object } = await cdp('DOM.resolveNode', { backendNodeId: node });
    const about = (await cdp('Runtime.callFunctionOn', { objectId: object.objectId, returnByValue: true, functionDeclaration: `function(){const path=[];for(let e=this;e&&e.nodeType===1&&path.length<4;e=e.parentElement)path.unshift(e.tagName.toLowerCase()+(e.id?'#'+e.id:'')+[...e.classList].map(c=>'.'+c).join(''));const s=getComputedStyle(this);return{selector:path.join(' > '),html:this.outerHTML.slice(0,200),text:this.innerText,style:{color:s.color,background:s.backgroundColor,font:s.font,padding:s.padding}}}` })).result.value;
    const ax = (await cdp('Accessibility.getPartialAXTree', { backendNodeId: node, fetchRelatives: false })).nodes[0]; const b = await box(node);
    const shot = await cdp('Page.captureScreenshot', { clip: { x: b[0], y: b[1], width: b[4] - b[0], height: b[5] - b[1], scale: 2 } });
    log('point gives the agent', { url: page.getURL(), role: ax.role.value, name: ax.name.value, ...about, box: b.slice(0, 2).concat(b.slice(4, 6)), imageBytes: Math.round(shot.data.length * 0.75) });
  } else log('point', 'NO EVENT');

  // 3. Following a divider for 60 frames
  const resized = new Map(); page.on('console-message', (e) => { const m = /^resize (\d+) (\S+)/.exec(e.message); if (m && !resized.has(+m[1])) resized.set(+m[1], +m[2]); });
  let applied = []; const on = (_e, b) => { applied.push([b.width, performance.timeOrigin + performance.now()]); view.setBounds(b); }; ipcMain.on('bounds', on);
  const sent = await js('drag()'); await wait(500);
  const at = new Map(applied); log('divider: ask to setBounds', { ms: stat(sent.map(([w, t]) => at.get(w) - t)) });
  const seen = sent.filter(([w]) => resized.has(w)); log('divider: ask to page resized', { widthsThePageSaw: `${seen.length} of 60`, ms: seen.length ? stat(seen.map(([w, t]) => resized.get(w) - t)) : null });

  // 4. What is on top?
  view.setBounds({ x: 300, y: 40, width: 560, height: 440 }); await js(`ph.style.width='560px';menu.hidden=false;0`);
  // 4a. a second transparent view above it
  const over = new WebContentsView({ webPreferences: { transparent: true, sandbox: true } }); over.setBackgroundColor('#00000000'); await over.webContents.loadURL('data:text/html,' + encodeURIComponent('<body style="margin:0"><div style="width:200px;height:120px;background:#ff0;font:14px system-ui">Menu in overlay view</div>'));
  win.contentView.addChildView(over); over.setBounds({ x: 340, y: 80, width: 200, height: 120 }); log('overlay view order', { children: win.contentView.children.length, overlayIsLast: win.contentView.children.at(-1) === over });
  win.contentView.removeChildView(over); over.webContents.close();
  // 4b. a still picture while something floats
  const t = []; for (let i = 0; i < 8; i++) { const a = performance.now(); const img = await page.capturePage(); await js(`new Promise(r=>{let m=document.getElementById('still')||Object.assign(document.createElement('img'),{id:'still',style:'width:100%;height:100%'});m.onload=()=>r(0);m.src=${JSON.stringify('data:image/jpeg;base64,' + img.toJPEG(85).toString('base64'))};ph.append(m)})`); t.push(performance.now() - a); }
  view.setVisible(false); await wait(200); await shoot('2-still-picture'); log('still picture ready in', { firstMs: Math.round(t[0]), laterMs: stat(t.slice(1)) }); view.setVisible(true); await js(`document.getElementById('still').remove();0`);
  log('page kept its state', await js(`document.getElementById('bed').value`, page));
  // 4c. <webview>: part of the page, so HTML can cover and clip it
  view.setVisible(false); const guest = new Promise((r) => win.webContents.once('did-attach-webview', (_e, wc) => r(wc))); await js(`ph.className='clip';ph.innerHTML='<webview src="${url}" partition="persist:spike-browser"></webview>';0`); const g = await guest; await new Promise((r) => g.once('did-finish-load', r));
  g.debugger.attach('1.3'); log('webview: debugger works', (await g.debugger.sendCommand('Runtime.evaluate', { expression: 'document.title' })).result.value);
  await js(`window.n=0;(async()=>{const w=document.querySelector('webview');for(let f=0;f<60;f++){ph.style.width=(560-f*4)+'px';await new Promise(requestAnimationFrame)}})()`);
  const before = g.id; await js(`(()=>{const d=document.createElement('div');d.style='position:absolute;left:0;top:0;width:200px;height:200px';document.body.append(d);d.append(document.querySelector('webview'))})()`); await wait(700); log('webview: moved in the DOM', { samePage: !g.isDestroyed() && before === g.id && await g.executeJavaScript('Math.round(performance.now())+" ms old"').catch(() => 'gone') });
  win.destroy(); site.close();
} catch (e) { log('FAILED', e.stack); } finish(); });
