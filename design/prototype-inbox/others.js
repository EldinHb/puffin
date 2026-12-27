// The rest of the window, and the three small designs: Auto on an approval, removing a project, a key for a plugin.
function railView() {
  const count = S.waiting.length;
  const all = [['inbox', 'Inbox', 'inbox'], ['chats', 'Projects and chats', 'forum'], ['files', 'Files', 'folder'], ['search', 'Search', 'search'], ['git', 'Git', 'commit'], ['board', 'Board', 'view_kanban'], ['schedules', 'Schedules', 'schedule'], ['plugins', 'Plugins', 'extension']];
  const one = ([id, name, pic]) => `<button type="button" class="${S.cat === id && !S.noside ? 'open' : ''}" ${attrs('cat', id)} data-key="cat-${id}" aria-label="${name}${id === 'inbox' && count ? `, ${count} waiting for you` : ''}">${icon(pic, { filled: S.cat === id })}${id === 'inbox' && count ? `<span class="badge" aria-hidden="true">${count}</span>` : ''}</button>`;
  return `${all.map(one).join('')}<span class="grow"></span>${one(['settings', 'Settings', 'settings'])}`;
}

function sideView() {
  if (S.cat === 'inbox') return inboxSide();
  if (S.cat === 'git') return gitSide();
  if (S.cat === 'settings') return `<div class="sidehead"><h2>Settings</h2></div><div class="scroll">${[['palette', 'Appearance'], ['forum', 'New chats'], ['bookmark', 'Prompts'], ['folder', 'Projects', 'projects'], ['merge', 'Pull requests', 'settings'], ['web', 'Browser'], ['notifications', 'Notifications', 'notices'], ['history', 'Kept files'], ['keyboard', 'Keyboard']].map(([pic, name, tab]) => `<button type="button" class="item ${tab && (S.tab.kind === tab || (tab === 'settings' && S.tab.kind === 'rules')) ? 'cur' : ''}" ${tab ? attrs('tab', tab) : attrs('none')} data-key="set-${name}">${icon(pic)}<span class="t">${name}</span></button>`).join('')}</div>`;
  if (S.cat === 'plugins') return `<div class="sidehead"><h2>Plugins</h2>${button('tonal', `${icon('add')}Add`, 'dialog', 'rights')}</div><div class="scroll"><section><h3>Added</h3><button type="button" class="item cur">${icon('extension')}<span class="t">Weather board</span>${S.key === 'none' ? '<small>Needs a key</small>' : ''}</button></section><section><h3>Comes with Puffin</h3>${['Files', 'Search', 'Git', 'Terminal', 'Board', 'Schedules', 'Browser'].map((name) => `<button type="button" class="item"><span class="t">${name}</span></button>`).join('')}</section></div>`;
  const chats = { 'garden-planner': [['Compare dates across zones', 'approval'], ['Use the time zone of the garden', 'disagree'], ['Frost warning at night', 'question'], ['Show the lowest temperature', 'result'], ...(S.asks.length || S.pinned || S.tab.of === 'old' ? [['Store the sensor readings', S.isOver ? 'old' : 'busy']] : []), ['Warn two days before frost', 'Working'], ['Colours of the map', '']], 'greenhouse-api': [['Send the plan by mail', ''], ['Look for old packages, 27 Dec', '']] };
  return `<div class="sidehead"><h2>Chats</h2>${button('tonal', `${icon('add')}New`, 'none')}</div><div class="scroll">${Object.entries(chats).map(([project, rows]) => `<section><h3 class="chatrow"><button type="button" aria-expanded="true">${icon('chevron_right')}<span>${project}</span></button><button type="button" class="icon" style="opacity:1" aria-label="More for ${project}" aria-haspopup="menu" ${attrs('project-menu', project)} data-key="more-${project}">${icon('more_horiz')}</button></h3>${rows.map(([name, says]) => `<button type="button" class="item ${S.tab.kind === 'chat' && (says === 'busy' ? 'old' : says) === (S.tab.of ?? 'approval') ? 'cur' : ''}"><span class="t">${name}</span>${says === 'busy' ? `<small class="working">Working${S.asks.length ? ` · ${words(S.asks.length, 'question')}` : ''}</small>` : ITEMS[says] ? (S.waiting.includes(says) ? '<small class="needed">Needs you</small>' : '') : says ? `<small class="working">${says}</small>` : ''}</button>`).join('')}</section>`).join('')}</div>`;
}

const composer = (mode, isWatched, above = '', hint = 'Reply') => `<div class="foot">${above}${isWatched ? `<p class="dim" style="padding:0 18px 6px">${icon('visibility')} Watches pull request 41. The agent of this chat knows what was done there, not what others wrote.</p>` : ''}<section class="composer"><textarea rows="1" aria-label="${hint}" placeholder="${hint}"></textarea><div class="row"><div class="chips"><button type="button" class="chip quiet mode">${icon(mode === 'Auto' ? 'bolt' : 'edit')}<span>${mode}</span></button><button type="button" class="chip quiet"><span>Sonnet 5.6, Medium</span>${icon('keyboard_arrow_down')}</button></div><button type="button" class="send" aria-label="Send">${icon('arrow_upward')}</button></div></section></div>`;
function chatView() {
  const isOpen = S.waiting.includes('approval');
  return `<div class="chat"><div class="scroll" tabindex="0"><div class="col"><div class="msg user"><div class="bubble">Compare the date of the forecast with the date in the garden</div></div>
    <div class="msg"><p>I need one more package for this.</p></div>
    ${isOpen ? approval({ title: 'Run a command', detail: 'npm install date-fns', reason: 'It downloads from the internet.', note: 'I need this to compare dates.', yes: 'Allow', auto: true }) : `<div class="msg answered"><button type="button" class="fold line">${icon('chevron_right')}<span>${icon('check')} You allowed this: Run a command · <code>npm install date-fns</code></span></button></div>${S.isAuto ? `<div class="msg told">${icon('bolt')}<p>You switched this chat to Auto. The agent judges by itself what is safe, and asks about the rest.</p></div>` : ''}<div class="msg"><div class="busy">${workingMark} Runs a command</div></div>`}
  </div></div>${composer(S.isAuto ? 'Auto' : 'Accept edits')}</div>`;
}
/** The chat that made the pull request goes on with it. */
const watchedChat = () => `<div class="chat"><div class="scroll" tabindex="0"><div class="col">
  <div class="msg user"><div class="bubble">The warning shows up a day late in Tokyo. Fix it and make a pull request.</div></div>
  <div class="msg"><p>It used the date of the server. It now uses the time zone of the garden.</p></div>
  <div class="msg accepted"><p>${icon('check_circle', { filled: true, cls: 'good' })}<span><b>Opened as pull request 41.</b> The agent goes on with it here, by itself, and comes to you after three rounds.</span></p></div>
  ${[['Round 1: Pushed and answered 3 comments of noor', 'r1'], ['Round 2: Pushed and answered 2 comments of noor. It did not agree with 1', 'r2'], ['Round 3: Answered 1 comment of noor. It did not agree', 'r3']].map(([text, id]) => `<div class="msg round"><div class="row">${icon('check_circle', { filled: true, cls: 'good' })}<button type="button" class="fold" aria-expanded="${S.open.has(id)}" ${attrs('fold', id)}>${icon('chevron_right')}<span>${text}</span></button></div></div>`).join('')}
  ${S.waiting.includes('disagree') ? disagreement() : ''}</div></div>${composer('Accept edits', true)}</div>`;

const projectsView = () => col(`<div class="projects"><h2>Projects</h2><section class="project"><h3>garden-planner</h3>
  <label class="textsetting"><span>Test command</span><input class="input codebox" value="npm test"><small class="dim">Runs after each turn that changed something. The result says how it went.</small></label>
  <label class="textsetting"><span>Setup command</span><input class="input codebox" value="npm ci"><small class="dim">Runs once in the copy that each new chat gets.</small></label>
  ${setting('Run commands in a sandbox', '', toggle(false, 'Run commands in a sandbox', 'none'))}
  <div class="row"><button type="button" class="text add">${icon('add')}Add a repository</button></div>
  ${setting('Remove from Puffin', 'Your folder and everything in it stays as it is.', button('tonal', 'Remove', 'remove-project', 'garden-planner'))}</section></div>`);

const noticesView = () => col(`<h2>Notifications</h2><p class="dim">A short message of the system, without a sound, only while you are not looking at Puffin. It says a name and what is needed, never a question or a command.</p>
  <section class="part">${setting('For chats that you started', 'When an agent needs you, is done or has failed.', toggle(true, 'For chats that you started', 'none'))}
  ${setting('Summaries', 'What waits for you, and what was done without you. Nothing comes when there is nothing to say.', toggle(true, 'Summaries', 'none'))}
  <div class="setting"><span>At</span><span class="chips">${S.summaries.map((time) => `<input class="input" type="time" aria-label="Summary at" value="${time}">`).join('')}<button type="button" class="chip quiet">${icon('add')}Add a time</button></span></div></section>
  <p class="dim">Pull requests, scheduled runs and teams send no message of their own. They count in the number at the Inbox at once.</p>`);

function pluginView() {
  const form = `<form class="keyline" data-form="key"><input class="input codebox" type="password" autocomplete="off" aria-label="Key for api.weather.example" placeholder="Paste the key here" data-words><button class="filled">Save</button>${S.key === 'replace' ? button('text', 'Cancel', 'key', 'saved') : ''}</form>`;
  return col(`<div class="pagehead"><span class="tile">${icon('extension')}</span><h2>Weather board</h2>${toggle(true, 'Weather board', 'none')}</div><p>Shows the forecast of your gardens beside a chat.</p>
    <h3>Key for api.weather.example</h3>
    ${S.key === 'saved' ? `<div class="setting"><span>${icon('key', { cls: 'keyic' })}A key is saved<small class="dim">Since 27 Dec 2026. Last used today, 13:05.</small></span><span class="row">${button('text', 'Replace', 'key', 'replace')}${button('text', 'Remove', 'key', 'none')}</span></div>` : `<p>${S.key === 'replace' ? 'The new key takes the place of the one that is saved.' : 'It needs a key of this service. You get one in your account there.'}</p>${form}`}
    <p class="dim">Puffin keeps it in the keychain of this Mac and adds it to requests to this address, and to no other. The plugin and agents never see it, and Puffin does not show it again.</p>
    <h3>What it may do</h3><ul class="can"><li>${icon('check')}<div>Talk to these sites:<ul><li><code>api.weather.example</code></li></ul></div></li><li>${icon('check')}<div>Use your key for <code>api.weather.example</code></div></li></ul>
    <div class="row">${button('tonal', 'Look for updates', 'none')}${button('text', 'Remove', 'none')}</div>`, 'plugin');
}

function dialogView() {
  if (S.dialog === 'remove') return `<dialog class="palette confirm" aria-labelledby="ask"><h2 id="ask">Remove garden-planner from Puffin?</h2><div><p>Your folder and everything in it stays as it is. In Puffin this is still going on:</p><ul class="gaps" style="margin:10px 0"><li>2 agents are at work. They stop.</li><li>“Show the lowest temperature” has work that you did not accept.</li><li>Pull requests 36, 41 and 43 are watched. That stops. On GitHub they stay as they are.</li><li>1 schedule is on. It stops.</li></ul><p class="dim">You can take this back for 14 days: add the same folder again, and its chats and their work are there.</p></div><div class="row end">${button('text', 'Cancel', 'dialog', '', 'autofocus')}${button('filled', 'Stop them and remove', 'remove-now')}</div></dialog>`;
  if (S.dialog === 'rights') return `<dialog class="approval rights" aria-labelledby="ask"><p class="by">${icon('shield', { filled: true })} Puffin asks for your approval</p><h3 id="ask">Add “Weather board”?</h3><p>From <code>https://example.com/weather-board</code>, commit 3f9a01c</p>
    <div class="read-all"><div><div class="well"><h4 style="color:var(--look)">With your key it can do what you can do there</h4><p>It can ask api.weather.example anything that your key allows, also when that costs money or changes something. Use a key that can only read, when the service has those.</p>
    <h4>It may</h4><ul><li>Talk to these sites:<ul><li><code>api.weather.example</code></li></ul></li><li>Use your key for this site:<ul><li><code>api.weather.example</code></li></ul></li></ul>
    <h4>It never sees the key</h4><p>Puffin adds it to each request. You enter it after this, on the page of the plugin.</p></div></div></div>
    <div class="answers"><button type="button" ${attrs('dialog', '')}>Not now</button><button type="button" class="yes" ${attrs('add-plugin')}>Add</button></div></dialog>`;
  return '';
}
