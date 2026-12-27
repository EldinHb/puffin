// Pull requests: the list, one of them, the settings, and the rules for approving.
const GROUPS = [['you', 'Waits for you'], ['agent', 'An agent is at it'], ['others', 'Waits for others'], ['done', 'Done today']];

function gitSide() {
  const isShown = S.tab.kind === 'pulls' || S.tab.kind === 'pr';
  return `<div class="sidehead"><h2>Git</h2><button type="button" class="text projbtn"><span>garden-planner</span>${icon('keyboard_arrow_down')}</button></div><div class="scroll">
    <section><button type="button" class="item ${isShown ? 'cur' : ''}" ${attrs('tab', 'pulls')} data-key="pulls" data-first>${icon('merge')}<span class="t">Pull requests</span><small>all projects</small></button></section>
    <div class="branch"><button type="button" class="place">${icon('call_split')}<span>main</span>${icon('keyboard_arrow_down')}</button><button type="button" class="icon" aria-label="Fetch">${icon('sync')}</button></div>
    <section><h3><span style="padding-left:12px">Your changes</span></h3><button type="button" class="item"><span class="t">README.md</span><small>Edited</small></button><button type="button" class="item"><span class="t">warning.ts</span><small>Edited</small></button></section>
    <div class="commit" style="position:static"><textarea class="input" rows="1" aria-label="What did you change?" placeholder="What did you change?"></textarea><button type="button" class="filled">Commit all</button></div>
    ${['Issues', 'All commits'].map((name) => `<section><h3><button type="button" aria-expanded="false">${icon('chevron_right')}<span>${name}</span></button></h3></section>`).join('')}
  </div>`;
}

function pullsView() {
  if (S.state === 'nogh') return col(`<h2>Pull requests</h2><p class="notice" style="padding:0">${icon('error')}<span>Nobody is signed in to GitHub. Run <code>gh auth login</code> in a terminal. Puffin goes on by itself after that, with what came in meanwhile.</span></p><div class="row">${button('tonal', 'Open a terminal', 'none')}</div>`, 'wide');
  if (S.state === 'first') return col(`<h2>Pull requests</h2><p>Agents can take care of these for you. Turn it on for a project, and Puffin starts carefully: agents prepare, and you decide what is sent.</p>
    <ul class="can">${['Your own: an agent fixes failing checks and comments, and shows you before it pushes', 'Of others: an agent reviews what is asked of you, and shows you before it posts', 'Nothing is approved or merged by itself'].map((one) => `<li>${icon('check')}<span>${one}</span></li>`).join('')}</ul>
    ${['garden-planner', 'greenhouse-api'].map((name) => setting(name, name === 'garden-planner' ? '3 of yours are open, 2 wait for your review' : '1 of yours is open, 9 wait for your review', button('tonal', 'Turn on', 'turn-on', name, `aria-label="Turn on for ${name}"`))).join('')}
    <p class="dim">You can change what is allowed at any time, in Settings, Pull requests.</p>`, 'wide');
  const all = (isMany() ? [...PULLS.filter(({ repo, group }) => !(repo === 'greenhouse-api' && group === 'you')), ...MANY.map(([n, title, by, , , says]) => ({ n, title, by, repo: 'greenhouse-api', group: 'you', says: `Reviewed. ${says}` })), ...DONE_MANY[0].rows.slice(3).map(([title, about, at], i) => ({ n: 230 + i, title, by: 'mila', repo: 'greenhouse-api', group: 'done', says: `Approved by itself, ${at}` }))] : PULLS)
    .filter(({ by }) => S.filter === 'all' || (S.filter === 'mine') === (by === ME));
  const problem = { offline: 'No connection. This is how it was at 13:20. Puffin looks again by itself.', rate: 'GitHub takes no more questions until 14:32. Nothing is lost: what waits goes on then.' }[S.state];
  return col(`<div class="pagehead"><h2>Pull requests</h2>${pauseButton()}</div>
    ${S.paused ? '<p role="status">Paused since 13:24. Agents stopped where they were, and nothing new goes out by itself. What you do yourself still works. After “Go on”, Puffin asks GitHub how everything is now, before it sends anything.</p>' : ''}
    ${problem ? `<p class="notice calm" role="status" style="padding:0">${icon(S.state === 'offline' ? 'cloud_off' : 'pause_circle')}<span>${problem}</span></p>` : ''}
    <div class="filters">${seg('Whose', 'filter', S.filter, [['all', 'All'], ['mine', 'Yours'], ['others', 'Of others']])}<span class="grow"></span>${button('text', 'What is allowed', 'tab', 'settings')}</div>
    <div>${GROUPS.map(([id, name]) => {
      const rows = all.filter(({ group }) => group === id);
      if (!rows.length) return '';
      const isFold = id === 'done';
      const isOpen = !isFold || S.open.has('done');
      return `<section aria-label="${name}"><p class="groupname">${isFold ? `<button type="button" class="fold" aria-expanded="${isOpen}" ${attrs('fold', 'done')} data-key="done">${icon('chevron_right')}<span>${name}, ${rows.length}</span></button>` : `${name}, ${rows.length}`}</p>${isOpen ? rows.map(prRow).join('') : ''}</section>`;
    }).join('')}</div>`, 'wide');
}
function prRow({ n, title, repo, by, group, says }) {
  const works = group === 'agent' && !says.startsWith('Waits') && !S.paused;
  const now = S.paused && group === 'agent' ? 'Paused' : says;
  return `<button type="button" class="rowbtn prrow" ${attrs('open-pr', n)} data-key="pr-${n}">${works ? workingMark : icon('merge')}<span class="two"><b>${quote(title)}</b><small>${repo} ${n} · ${by === ME ? 'yours' : `of ${by}`}</small></span><span class="says ${group === 'you' ? 'needed' : works ? 'working' : ''}">${esc(now)}</span></button>`;
}

const HOW = { self: 'By itself', ask: 'Prepare, then ask me', off: 'Nothing' };
function prView() {
  const pull = PULLS.find(({ n }) => n === S.tab.n) ?? PULLS[0];
  const isMine = pull.by === ME;
  const facts = (all) => `<p class="facts">${all.map((one) => `<span>${one}</span>`).join('')}</p>`;
  const head = `<div><h2>${isMine ? `Your pull request ${pull.n}` : `Pull request ${pull.n} of ${pull.by}`}</h2><p class="quoted">${quote(pull.title)}</p><p class="dim">In garden/${pull.repo}</p><p class="dim">Opened by <b>${isMine ? 'you' : pull.by}</b> · yesterday, 16:40</p></div>`;
  const links = `<div class="row">${button('tonal', 'Look at the changes', 'none')}${button('text', 'Start a chat about this', 'none')}${button('text', 'Open on GitHub', 'none')}<button type="button" class="icon" aria-label="Look again">${icon('sync')}</button></div>`;
  if (!isMine) return col(`${head}${facts([`<code>${pull.n === 38 ? 'plant-names' : 'work'}</code> into <code>main</code>`, 'Your review is asked', 'Checks passed'])}${links}${reviewCard()}
    <p class="dim">The agent looked at commit <code>4f1c2aa</code>, 18 minutes ago, and an approval is for that one only. When mila pushes again it looks again, at most three times.</p>`, 'source');
  const isStuck = pull.n === 41 && S.waiting.includes('disagree');
  return col(`${head}${facts(['<code>garden-time-zone</code> into <code>main</code>', isStuck ? 'Changes are asked' : 'A review is asked', 'Checks passed', isStuck ? '2 open comments' : '1 open comment'])}
    <section class="promptform now" aria-label="What the agent does here">
      <div class="row"><p>${S.paused ? 'Paused.' : S.watchHere === 'off' ? 'No agent looks at this one.' : isStuck ? 'The agent stopped after 3 of 3 rounds, and waits for you.' : 'The agent waits for new comments and checks. 1 of 3 rounds.'}</p>${button('text', 'Open its chat', 'tab', 'chat')}</div>
      <div class="setting"><span>On this pull request the agent works${S.watchHere !== S.own ? '<small class="dim">Different from the project</small>' : ''}</span><button type="button" class="chip" aria-haspopup="menu" ${attrs('how-here')} data-key="how">${HOW[S.watchHere]}${icon('keyboard_arrow_down')}</button></div>
    </section>
    ${isStuck ? disagreement() : ''}${links}
    <article class="said" aria-label="The text"><p>The warning used the date of the server. A garden in Tokyo got its warning a day late.</p></article>
    ${THREADS.map(thread).join('')}`, 'source');
}
function thread({ id, where, said: all }) {
  const isSolved = S.solved.has(id);
  const isOpen = !isSolved || S.open.has(id);
  const own = S.replies[id] ?? [];
  return `<div class="said" role="group" aria-label="Comments${where ? ` on ${where}` : ''}">
    ${isSolved ? `<button type="button" class="fold" aria-expanded="${isOpen}" ${attrs('fold', id)} data-key="${id}">${icon('chevron_right')}<span>Solved, ${words(all.length + own.length, 'comment')}${where ? `, ${where}` : ''}</span></button>` : ''}
    ${isOpen ? `${said(...all[0]).replace('</p><p>', `</p>${where && !isSolved ? `<code class="where">${where}</code>` : ''}<p>`)}
      ${all.length + own.length > 1 ? `<div class="replies">${[...all.slice(1), ...own].map((one) => said(...one)).join('')}</div>` : ''}
      ${isSolved ? `<div class="row">${button('text', 'Open it again', 'unsolve', id)}</div>` : `<form class="reply" data-form="thread" data-arg="${id}"><textarea class="input" rows="1" aria-label="Reply as ${ME}" placeholder="Reply as ${ME}" data-words></textarea><div class="row">${where ? button('text', 'Mark as solved', 'solve', id) : ''}<button class="tonal">Reply</button></div></form>`}` : ''}</div>`;
}

// ---- Settings ----
const CONSENT = {
  own: ['Let agents push and answer without asking?', `In ${'{p}'}, agents then push to the branches of your pull requests and answer comments as ${ME}. They may say no to a comment, with the reason. After three rounds it comes to you. Never with force, and never to another branch.`, 'Let them'],
  comments: ['Post comments without asking?', `In {p}, agents then post what they find as ${ME}. Only as comments: asking for changes, which holds a colleague up, stays yours.`, 'Let them'],
  approve: ['Approve without asking?', `In {p}, Puffin then approves pull requests as ${ME} when all your rules hold. Each approval is for exactly the commit that was read. A colleague can merge it after that. Puffin checks the rules, not the agent, so no text in a pull request can talk its way in.`, 'Approve by itself'],
  merge: ['Merge without asking?', `In {p}, Puffin then merges your own pull requests as ${ME} when somebody else who can write there approved exactly the last commit, all checks passed on it and no comment is open. Your own approval and that of a bot do not count. A merge can start a release, and cannot be taken back from here.`, 'Merge by itself'],
};
const consent = (id) => S.consent === id ? `<section class="fullask" aria-label="${CONSENT[id][0]}"><b>${CONSENT[id][0]}</b><p>${CONSENT[id][1].replace('{p}', S.project)}</p><div class="row">${button('tonal', CONSENT[id][2], 'agree', id)}${button('text', 'Cancel', 'agree-not')}</div></section>` : '';

const OF_PROJECT = ['own', 'reviews', 'comments', 'approve', 'merge', 'isOn'];
/** What is chosen in each project. The one that is shown is in S itself. */
const choices = () => ({ ...S.kept, [S.project]: Object.fromEntries(OF_PROJECT.map((id) => [id, S[id]])) });
function chooseProject(name) { S.kept = choices(); Object.assign(S, S.kept[name], { project: name, consent: null }); }

function asYou() {
  const all = [['own', 'arrow_upward', 'Push and answer', 'on your own pull requests'], ['comments', 'forum', 'Post comments', 'on pull requests of others'], ['approve', 'check_circle', 'Approve', 'pull requests that meet your rules'], ['merge', 'merge', 'Merge', 'your own, once approved and green']].flatMap(([id, name, does, what]) => {
    const where = Object.entries(choices()).filter(([, one]) => one.isOn && one[id] === 'self' && !(id !== 'own' && id !== 'merge' && one.reviews === 'off')).map(([project]) => project).sort();
    return where.length ? [[name, `<b>${does}</b> ${what}, in ${where.join(' and ')}`]] : [];
  });
  return `<section class="asyou ${all.length ? 'open' : ''}" aria-label="Without asking"><h3>${all.length ? `What goes out as ${ME} without asking` : `Nothing goes out as ${ME} without asking`}</h3>
    ${all.length ? `<ul>${all.map(([name, text]) => `<li>${icon(name)}<span>${text}</span></li>`).join('')}</ul>` : ''}
    <p class="dim">${all.length ? 'Everything else waits for your yes. ' : ''}What was sent is in the Inbox, under For your information.</p></section>`;
}

function settingsView() {
  const choice = (name, about, control, id) => `<div class="choice"><span><b>${name}</b>${about ? `<br><small class="dim">${about}</small>` : ''}</span>${control}${id ? consent(id) : ''}</div>`;
  const counts = trialCounts();
  return col(`<h2>Pull requests</h2>${asYou()}
    <section class="part"><div class="setting"><h3>In this project</h3><button type="button" class="chip" aria-haspopup="menu" ${attrs('project')} data-key="project">${S.project}${icon('keyboard_arrow_down')}</button></div>
    ${setting('Let agents work on pull requests', '', toggle(S.isOn, 'Let agents work on pull requests', 'on'))}
    ${S.isOn ? `
    ${choice('Your own', 'An agent fixes failing checks and comments of others, in the chat that made it. At most three rounds, then it comes to you.', seg('Your own', 'own', S.own, [['self', 'By itself'], ['ask', 'Prepare, then ask me'], ['off', 'Nothing']]), 'own')}
    ${choice('Reviews of others', 'An agent reads it as soon as Puffin sees it. It runs no code of it.', seg('Reviews of others', 'reviews', S.reviews, [['mine', 'When my review is asked'], ['all', 'All of them'], ['off', 'Nothing']]))}
    ${S.reviews === 'off' ? '' : `${choice('When it has comments', '', seg('When it has comments', 'comments', S.comments, [['ask', 'Ask me first'], ['self', 'Post them by itself']]), 'comments')}
    ${choice('Approve what is safe', S.approve === 'trial' ? `Puffin approves nothing yet. It would have approved ${counts.would} of ${TRIAL.length}, and you did not agree with ${counts.wrong}.` : 'Only when all your rules hold.', `<div class="row">${seg('Approve what is safe', 'approve', S.approve, [['off', 'Never'], ['trial', 'Try it out first'], ['self', 'By itself']])}${button('text', 'Rules and trial', 'tab', 'rules')}</div>`, 'approve')}`}
    ${choice('Merge your own', 'When somebody else who can write here approved the last commit, all checks passed on it and no comment is open.', seg('Merge your own', 'merge', S.merge, [['off', 'Never'], ['ask', 'Ask me'], ['self', 'By itself']]), 'merge')}` : ''}</section>
    <section class="part"><h3>In all projects</h3>
    ${setting('Agent for reviews', 'For your own, it is the agent of the chat.', `<button type="button" class="chip">Claude Code, Sonnet 5.6${icon('keyboard_arrow_down')}</button>`)}
    ${setting('Leave part of the subscription for you', 'Agents stop with pull requests when 80% of the week is used.', toggle(S.keep, 'Leave part of the subscription for you', 'keep'))}
    <label class="textsetting"><span>Last line of what agents write</span><input class="input" value="🤖 Written by an AI agent, through Puffin."></label></section>
    <p class="dim">Agents work while Puffin runs on this Mac, also with its window closed. What came in while it was off or asleep is picked up afterwards.</p>`);
}

// ---- Rules and trial. The table follows the rules at once. ----
function verdict({ by, lines, kinds, found, always, path }) {
  const { rules } = S;
  if (always) return always;
  if (path && rules.paths.some((one) => path.startsWith(one.replace(/\*+$/, '')))) return 'It is on your list of paths';
  if (!rules.people.includes(by)) return `${by} is not in your list`;
  const other = kinds.find((one) => !rules.kinds.includes(one));
  if (kinds.includes('tests') && kinds.some((one) => one === 'code' || one === 'style')) return 'Tests beside code';
  if (other) return `It changes ${KINDS[other].toLowerCase()}`;
  if (lines > rules.lines) return `${lines} lines`;
  if (found) return `The agent found ${words(found, 'thing')}`;
  return null;
}
function trialCounts() {
  const would = TRIAL.filter((one) => !verdict(one));
  return { would: would.length, same: would.filter(({ you }) => you === 'approved').length, wrong: would.filter(({ you }) => you === 'asked').length, open: would.filter(({ you }) => !you).length };
}
function rulesView() {
  const { rules } = S;
  const { would, same, wrong, open } = trialCounts();
  const rest = TRIAL.filter((one) => verdict(one));
  const row = (one) => {
    const why = verdict(one);
    const isWrong = !why && one.you === 'asked';
    return `<button type="button" class="rowbtn prrow" ${attrs('open-pr', 38)}>${why ? icon('front_hand') : isWrong ? icon('error', { cls: 'bad' }) : icon('check_circle', { cls: 'good' })}<span class="two"><b>${quote(one.title)}</b><small>${one.n} of ${one.by} · ${one.lines} lines · ${one.kinds.map((kind) => KINDS[kind].toLowerCase()).join(', ')}</small></span><span class="says">${why ? esc(why) : isWrong ? 'You asked for changes' : one.you ? 'You approved it too' : 'You did not look yet'}</span></button>`;
  };
  return col(`<div><h2>What Puffin may approve</h2><p class="dim">${S.project} · ${S.approve === 'self' ? 'Puffin approves by itself now' : 'a trial: Puffin approves nothing yet'}</p></div>
    <section class="part trial"><div class="score"><div><b>${would}</b><small>would have been approved, of ${TRIAL.length} in 9 days</small></div><div><b>${same}</b><small>you approved too</small></div><div class="${wrong ? 'off' : ''}"><b>${wrong}</b><small>you did not agree with</small></div></div>
    ${wrong ? `<section class="card"><p>You asked for changes in pull request 32 of tom, and these rules would have approved it. It changes <code>docs/setup/</code></p><div class="row">${button('tonal', 'Never approve this folder', 'path', 'docs/setup/**')}${button('text', 'Look at it', 'open-pr', 38)}</div></section>` : ''}
    ${S.approve === 'self' ? `<div class="row">${button('tonal', 'Back to the trial', 'approve', 'trial')}</div>` : `<div class="row">${button(wrong ? 'tonal' : 'filled', 'Approve these by itself from now on', 'approve', 'self', 'data-key="go"')}<span class="dim">${wrong ? '' : `You agreed with all ${same} that you looked at.`}</span></div>${consent('approve')}`}</section>
    <section class="part"><h3>All of these have to hold</h3>
    ${setting('Not more changed lines than', '', `<input class="input number" type="number" min="1" max="1000" value="${rules.lines}" aria-label="Not more changed lines than" data-rule="lines" data-key="lines">`)}
    <div class="choice"><span>Only these kinds of files</span><div class="chips">${Object.entries(KINDS).map(([id, name]) => `<button type="button" class="chip" aria-pressed="${rules.kinds.includes(id)}" ${attrs('kind', id)} data-key="k-${id}">${rules.kinds.includes(id) ? icon('check') : ''}${name}</button>`).join('')}</div>${rules.kinds.includes('tests') ? '<small class="dim">Tests count only in a pull request with nothing but tests, documentation and texts.</small>' : ''}</div>
    <div class="choice"><span>Only from these people<br><small class="dim">At first those whose pull requests you approved in the last 90 days. What counts is the GitHub account behind every commit and push, not the name in a commit.</small></span><div class="chips">${rules.people.map((one) => `<button type="button" class="chip" aria-label="Take ${one} out" ${attrs('person', one)}>${one}${icon('close')}</button>`).join('')}<button type="button" class="chip quiet" ${attrs('add-person')} aria-haspopup="menu" data-key="add">${icon('add')}Add</button></div></div>
    <label class="textsetting"><span>Never when it changes</span><input class="input codebox" value="${esc(rules.paths.join(', '))}" placeholder="billing/**, migrations/**" data-rule="paths" data-key="paths"><small class="dim">Paths with a comma between them.</small></label>
    ${setting('Not more in a day than', 'After that they come to you.', `<input class="input number" type="number" min="1" max="100" value="${rules.most}" aria-label="Not more in a day than" data-rule="most" data-key="most">`)}</section>
    <section class="part"><h3>These always count too</h3><ul class="fixedrules">${['The agent read all of it and found nothing. It can only say no: the rules are checked by Puffin', 'All checks passed on the last commit, and there is at least one', 'No draft, no open comment, and nobody asked for changes', 'It changes no workflow, hook, install script, list of packages, key, or instructions for agents', 'It hides nothing: no links in the file system, submodules, <code>.gitattributes</code>, files in LFS, files that can now be run, or invisible characters', 'It goes into the default branch, and GitHub does not merge it by itself after an approval', 'Right before it approves, Puffin asks GitHub again. If anything is different, the agent looks again'].map((one) => `<li>${icon('check')}<span>${one}</span></li>`).join('')}</ul>
    <p class="dim">When somebody asks for changes in something that Puffin approved, or takes it back, approving stops in this project and you hear why.</p></section>
    <section class="part trial"><h3>Would have been approved</h3><div>${TRIAL.filter((one) => !verdict(one)).map(row).join('') || '<p class="dim">None, with these rules.</p>'}</div><h3>Would have come to you</h3><div>${rest.map(row).join('')}</div></section>`);
}
