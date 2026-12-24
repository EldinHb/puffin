/* Example content. Everything on screen comes from here, so diffs, search and git agree with each other. */
const PRODUCT = 'Puffin';

const FILES = {
  'garden-planner': {
    'README.md': `# Garden planner

Plan your beds, see what to sow, and get a warning before frost.

    npm install
    npm run dev
`,
    'package.json': `{
  "name": "garden-planner",
  "version": "1.4.0",
  "scripts": {
    "dev": "vite",
    "test": "vitest run"
  },
  "dependencies": {
    "react": "19.1.0",
    "fastify": "5.3.2"
  }
}
`,
    'server/db.ts': `import { open } from "./sqlite";

export const db = open("garden.db");

export function gardenById(id: string) {
  return db.get("select * from gardens where id = ?", id);
}
`,
    'server/index.ts': `import { serve } from "./http";
import { gardenById } from "./db";

serve({
  "GET /gardens/:id": ({ id }) => gardenById(id),
});
`,
    'src/app.tsx': `import { BedGrid } from "./beds/BedGrid";
import { FrostBanner } from "./frost/FrostBanner";

export function App({ garden }) {
  return (
    <main>
      <FrostBanner garden={garden} />
      <h1>My beds</h1>
      <BedGrid beds={garden.beds} />
    </main>
  );
}
`,
    'src/beds/BedGrid.tsx': `import { Bed } from "./Bed";
import { moveBed } from "./actions";

export function BedGrid({ beds }) {
  return (
    <section className="beds">
      {beds.map((bed) => (
        <Bed key={bed.id} bed={bed} onMove={moveBed} />
      ))}
    </section>
  );
}
`,
    'src/frost/FrostBanner.tsx': `import { frostWarning } from "./warning";

export function FrostBanner({ garden }) {
  const warning = frostWarning(garden.forecast, new Date());
  if (!warning) return null;
  return <p role="status">{warning.text}</p>;
}
`,
    'src/frost/warning.ts': `import type { Forecast } from "./forecast";

const FROST_POINT = 2; // degrees, a little early on purpose

export function frostWarning(forecast: Forecast, now: Date) {
  const today = now.toISOString().slice(0, 10);
  const night = forecast.nights.find((n) => n.date === today);

  if (!night || night.low > FROST_POINT) return null;
  return { date: night.date, text: "Frost tonight. Cover the beans." };
}
`,
    'src/frost/warning.test.ts': `import { expect, test } from "vitest";
import { frostWarning } from "./warning";

test("warns when tonight is cold", () => {
  const forecast = { nights: [{ date: "2026-04-14", low: 1 }] };
  const now = new Date("2026-04-14T12:00:00Z");
  expect(frostWarning(forecast, now)).not.toBeNull();
});
`,
  },
  'recipe-box': {
    'README.md': `# Recipe box

Keep recipes and print them on one page.
`,
    'src/print.css': `@media print {
  .recipe { columns: 2; font-size: 11pt; }
  nav, footer { display: none; }
}
`,
  },
};

/* What each job changes. The "after" text is only written to main when the user accepts it. */
const CHANGES = {
  frost: {
    branch: 'fix/frost-day',
    files: {
      'src/frost/warning.ts': `import type { Forecast } from "./forecast";

const FROST_POINT = 2; // degrees, a little early on purpose

export function frostWarning(forecast: Forecast, now: Date) {
  const today = dayIn(forecast.timeZone, now);
  const night = forecast.nights.find((n) => n.date === today);

  if (!night || night.low > FROST_POINT) return null;
  return { date: night.date, text: "Frost tonight. Cover the beans." };
}

// The day as the garden sees it, not as the server sees it.
function dayIn(timeZone: string, now: Date) {
  return new Intl.DateTimeFormat("sv-SE", { timeZone }).format(now);
}
`,
      'src/frost/warning.test.ts': `import { expect, test } from "vitest";
import { frostWarning } from "./warning";

test("warns when tonight is cold", () => {
  const forecast = { timeZone: "UTC", nights: [{ date: "2026-04-14", low: 1 }] };
  const now = new Date("2026-04-14T12:00:00Z");
  expect(frostWarning(forecast, now)).not.toBeNull();
});

test("uses the day of the garden, not of the server", () => {
  const nights = [{ date: "2026-04-15", low: 0 }];
  const now = new Date("2026-04-14T22:30:00Z"); // already the 15th in the garden
  expect(frostWarning({ timeZone: "Europe/Paris", nights }, now)).not.toBeNull();
});
`,
    },
  },
  share: {
    branch: 'feature/share-garden',
    files: {
      'server/index.ts': `import { serve } from "./http";
import { gardenById } from "./db";
import { createInvite, acceptInvite, removeInvite } from "./invites";
import { requireRole } from "./members";

serve({
  "GET /gardens/:id": ({ id, user }) => {
    requireRole(id, user, "look");
    return gardenById(id);
  },
  "POST /gardens/:id/invites": createInvite,
  "POST /invites/:code": acceptInvite,
  "DELETE /invites/:code": removeInvite,
});
`,
      'server/invites.ts': `import { randomBytes } from "node:crypto";
import { db } from "./db";
import { addMember, requireRole } from "./members";

const WEEK = 7 * 24 * 60 * 60 * 1000;

export function createInvite({ id, user, role }) {
  requireRole(id, user, "owner");
  const code = randomBytes(16).toString("base64url");
  db.run("insert into invites values (?, ?, ?, ?)", code, id, role, Date.now() + WEEK);
  return { code };
}

export function acceptInvite({ code, user }) {
  const invite = db.get("select * from invites where code = ?", code);
  if (!invite || invite.expires < Date.now()) throw new Error("This link no longer works");
  addMember(invite.garden, user, invite.role);
}

export function removeInvite({ code, user }) {
  const invite = db.get("select * from invites where code = ?", code);
  requireRole(invite.garden, user, "owner");
  db.run("delete from invites where code = ?", code);
}
`,
      'server/members.ts': `import { db } from "./db";

const RANK = { look: 1, edit: 2, owner: 3 };

export function addMember(garden: string, user: string, role: keyof typeof RANK) {
  db.run("insert into members values (?, ?, ?)", garden, user, role);
}

export function requireRole(garden: string, user: string, role: keyof typeof RANK) {
  const member = db.get("select role from members where garden = ? and user = ?", garden, user);
  if (!member || RANK[member.role] < RANK[role]) throw new Error("Not allowed");
}
`,
      'src/beds/BedGrid.tsx': `import { Bed } from "./Bed";
import { moveBed } from "./actions";

export function BedGrid({ beds, role }) {
  const canEdit = role !== "look";
  return (
    <section className="beds">
      {beds.map((bed) => (
        <Bed key={bed.id} bed={bed} onMove={canEdit ? moveBed : undefined} />
      ))}
    </section>
  );
}
`,
      'src/share/ShareDialog.tsx': `import { useState } from "react";
import { createInvite } from "./api";

export function ShareDialog({ garden }) {
  const [role, setRole] = useState("look");
  const [link, setLink] = useState("");

  return (
    <dialog open aria-labelledby="share-title">
      <h2 id="share-title">Share this garden</h2>
      <label>
        Guests can
        <select value={role} onChange={(e) => setRole(e.target.value)}>
          <option value="look">look</option>
          <option value="edit">look and edit</option>
        </select>
      </label>
      <button onClick={async () => setLink(await createInvite(garden.id, role))}>
        Make a link
      </button>
      {link && <output>{link}</output>}
    </dialog>
  );
}
`,
    },
  },
};

const TESTS = {
  frost: ['warns when tonight is cold', 'uses the day of the garden, not of the server', '41 other tests, unchanged'],
  share: ['an invite link works once it is made', 'an invite link stops working after a week', 'an invite link stops working when it is removed', 'a guest who can look cannot move a bed', 'a guest who can edit can move a bed', '43 other tests, unchanged'],
};

const AGENTS = {
  lead: { name: 'Lead', app: 'Claude Code', shape: 'a', icon: 'star' },
  backend: { name: 'Backend', app: 'Codex', shape: 'b', icon: 'database' },
  interface: { name: 'Interface', app: 'Claude Code', shape: 'c', icon: 'web' },
  reviewer: { name: 'Reviewer', app: 'Antigravity', shape: 'd', icon: 'rule' },
};
const APPS = ['Claude Code', 'Codex', 'Antigravity'];
const LIMITS = ['$2', '$5', '$10', '$25'];
const STAGES = ['Plan', 'Build', 'Check', 'Finish'];

const EXAMPLE_SMALL = 'The frost warning shows up a day late for some gardens. Can you fix it?';
const EXAMPLE_BIG = 'I want to share my garden with a neighbour. Some people should only be able to look.';

/* ---- Scripts. Each step changes the chat, then waits `t` ms before the next one. ---- */

const work = (icon, text, detail) => ({ icon, text, detail });

function smallScript(c) {
  let m, task;
  return [
    { t: 700, run() { task = { id: c.id + '-1', title: 'Fix the day of the frost warning', agent: 'lead', stage: 1, note: 'Reading the frost code' }; c.tasks = [task]; c.title = 'Frost warning a day late'; m = add(c, { type: 'agent', busy: 'Reading the frost code', steps: [], text: '' }); } },
    { t: 1300, run() { m.steps.push(work('description', 'Read 3 files', 'src/frost/warning.ts\nsrc/frost/FrostBanner.tsx\nsrc/frost/warning.test.ts')); m.busy = task.note = 'Writing a test that fails'; } },
    { t: 1300, run() { m.steps.push(work('edit', 'Added a failing test', 'uses the day of the garden, not of the server')); m.steps.push(work('terminal', 'Ran the tests: 1 failed', '$ npm test\n✗ uses the day of the garden, not of the server\n  expected null not to be null\n42 passed, 1 failed')); m.busy = task.note = 'Changing how the day is worked out'; } },
    { t: 1400, run() { m.steps.push(work('edit', 'Changed src/frost/warning.ts', 'The day now comes from the time zone of the garden.')); m.busy = task.note = 'Running the tests'; task.stage = 2; } },
    { t: 1200, run() { m.steps.push(work('terminal', 'Ran the tests: all passed', '$ npm test\n43 passed in 1.8 s')); m.busy = null; m.took = '48 s'; m.text = 'Fixed. The warning used the date of the server, so a garden east of it was still on “yesterday” in the evening. It now uses the time zone of the garden. I added a test for that case.'; task.stage = 3; task.note = 'Ready to accept'; c.spent = '$0.42'; add(c, { type: 'result', job: 'frost', state: 'open' }); } },
  ];
}

const shareTasks = (id) => [
  { id: id + '-1', title: 'Store who may see a garden', agent: 'backend', stage: 0, note: 'Not started' },
  { id: id + '-2', title: 'Invite links that expire', agent: 'backend', stage: 0, note: 'Not started' },
  { id: id + '-3', title: 'Share window', agent: 'interface', stage: 0, note: 'Not started' },
  { id: id + '-4', title: 'No editing for guests who only look', agent: 'interface', stage: 0, note: 'Not started' },
  { id: id + '-5', title: 'Review and test it all', agent: 'reviewer', stage: 0, note: 'Waits for the others' },
];

function planScript(c) {
  let m;
  return [
    { t: 700, run() { c.title = 'Share a garden'; m = add(c, { type: 'agent', busy: 'Looking at how gardens are stored', steps: [], text: '' }); } },
    { t: 1700, run() { m.steps.push(work('description', 'Read 6 files', 'server/db.ts\nserver/index.ts\nsrc/app.tsx\nsrc/beds/BedGrid.tsx\npackage.json\nREADME.md')); m.busy = null; m.took = '35 s'; m.text = 'This touches the server and the screens, so I would split it up. Here is my plan. Nothing starts until you approve it.'; c.tasks = shareTasks(c.id); c.spent = '$0.18'; c.limit = '$10'; add(c, { type: 'plan', state: 'open', team: { backend: 'Codex', interface: 'Claude Code', reviewer: 'Antigravity' } }); } },
  ];
}

function teamScript(c) {
  const T = (n) => c.tasks[n - 1];
  const say = (from, to, text) => c.talk.push({ from, to, text, at: clock(c) });
  const set = (n, stage, note) => { T(n).stage = stage; T(n).note = note; };
  let review;
  return [
    { t: 900, run() { add(c, { type: 'team' }); say('lead', 'all', 'Backend starts with members, Interface with the share window. Use the roles “look”, “edit” and “owner” everywhere.'); set(1, 1, 'Adding the members table'); set(3, 1, 'Drawing the window'); } },
    { t: 1800, run() { say('interface', 'backend', 'What will the invite call give back? I need it for the “Make a link” button.'); } },
    { t: 1500, run() { say('backend', 'interface', 'POST /gardens/:id/invites gives { code }. Build the link from that code.'); T(1).note = 'Writing the role check'; } },
    { t: 1700, run() { say('interface', 'lead', 'Can guests edit beds, or only look? The request says “some people”. That changes the window.'); T(3).note = 'Waits for your answer'; add(c, { type: 'question', from: 'interface', title: 'What may a guest do?', text: 'You wrote that some people should only look. What should the share window offer?', options: ['Only look', 'The owner chooses per guest'], answer: null }); } },
    { t: 1600, run() { set(1, 3, 'Done'); set(2, 1, 'Making the links'); say('backend', 'all', 'Members are in. Every call now checks the role, so new calls should use requireRole.'); c.spent = '$2.10'; } },
    { t: 1500, wait: 'question', run() { T(2).note = 'Letting links expire after a week'; } },
    { t: 1600, run() { const a = c.msgs.find(x => x.type === 'question').answer; say('lead', 'interface', `The user answered: “${a}”. ${a === 'Only look' ? 'Leave “edit” out of the window.' : 'Show both choices, with “look” first.'}`); T(3).note = 'Adding the choice'; } },
    { t: 1600, run() { set(3, 3, 'Done'); set(4, 1, 'Hiding the move handle'); set(2, 2, 'Being reviewed'); set(5, 1, 'Reading the invite code'); say('interface', 'reviewer', 'The share window is ready. Beds are next.'); } },
    { t: 1900, run() { say('reviewer', 'backend', 'A removed link still works if somebody already has the page open. Please check it again when the link is used.'); set(2, 1, 'Fixing a review comment'); } },
    { t: 1800, run() { say('backend', 'reviewer', 'Right. Fixed, with a test: “an invite link stops working when it is removed”.'); set(2, 3, 'Done'); set(4, 2, 'Being reviewed'); T(5).note = 'Running all tests'; T(5).stage = 2; c.spent = '$4.35'; } },
    { t: 1700, run() { say('reviewer', 'lead', '48 tests pass. Two gaps to tell the user: links are not sent by email, and I could not test it on a phone.'); set(4, 3, 'Done'); set(5, 3, 'Done'); } },
    { t: 900, run() { c.tasks.forEach(t => t.note = 'Ready to accept'); c.spent = '$4.61'; review = add(c, { type: 'agent', took: '14 min', steps: [work('groups', 'Four agents worked on five tasks', 'Backend: members, invite links\nInterface: share window, no editing for guests\nReviewer: review and tests'), work('science', 'Ran the tests: all passed', '$ npm test\n48 passed in 3.1 s')], text: 'Sharing works. You make a link, choose what the guest may do, and the link stops working after a week or when you remove it. Reviewer found one mistake and Backend fixed it.' }); add(c, { type: 'result', job: 'share', state: 'open', reviewer: true, gaps: ['Links are not sent by email. You copy and send them yourself.', 'Not tested on a phone.'] }); } },
  ];
}

/* ---- Other content ---- */

const SCHEDULES = () => [
  { id: 's1', on: true, title: 'Check for outdated packages', text: 'Look for outdated packages. Update the safe ones and run the tests.', every: 'Week', time: '08:00', project: 'garden-planner', limit: '$2', runs: [['Mon 21 Dec', '2 packages updated, tests passed'], ['Mon 14 Dec', 'Nothing to update'], ['Mon 7 Dec', '1 package updated, tests passed']] },
  { id: 's2', on: false, title: 'Write the release notes', text: 'Read the commits since the last release and draft release notes in plain English.', every: 'Weekday', time: '17:00', project: 'garden-planner', limit: '$2', runs: [] },
];

const LEVELS = {
  data: ['Data only', 'Adds looks or text. Runs no code.'],
  commands: ['Commands', 'May run the commands it lists.'],
  panel: ['Sandboxed panel', 'Runs in its own box, without network or files unless listed.'],
  trusted: ['Trusted code', 'Runs as part of the app. Only from people you trust.'],
};
const PLUGINS = () => [
  { id: 'files', name: 'Files', icon: 'folder', builtin: true, on: true, level: 'trusted', about: 'Browse and edit the files of a project.', can: ['Read and change files in the project'], versions: ['1.0'] },
  { id: 'search', name: 'Search', icon: 'search', builtin: true, on: true, level: 'trusted', about: 'Find text in the files of a project.', can: ['Read files in the project'], versions: ['1.0'] },
  { id: 'git', name: 'Git', icon: 'account_tree', builtin: true, on: true, level: 'trusted', about: 'Commit your own changes and push.', can: ['Read and change files in the project', 'Run git'], versions: ['1.0'] },
  { id: 'board', name: 'Board', icon: 'view_kanban', builtin: true, on: true, level: 'trusted', about: 'See the tasks from your chats in columns.', can: ['Read the tasks in your chats'], versions: ['1.0'] },
  { id: 'schedules', name: 'Schedules', icon: 'schedule', builtin: true, on: true, level: 'trusted', about: 'Start a chat at a set time.', can: ['Start chats'], versions: ['1.0'] },
  { id: 'browser', name: 'Browser', icon: 'language', builtin: true, on: true, level: 'trusted', about: 'Look at your app and point at what should change.', can: ['Open web pages', 'Send what you point at to a chat'], versions: ['1.0'] },
  { id: 'ledger', name: 'Ledger theme', icon: 'palette', on: true, level: 'data', about: 'Square corners, slab headings and tighter rows. Pick it in Settings, under Appearance.', can: ['Change colour, shape, type, motion, spacing and icons'], versions: ['1.2', '1.1'], commands: [{ id: 'ledger', name: 'Use the Ledger theme', icon: 'palette', theme: 'ledger' }] },
];

const KEYS = [
  ['Pane keys', 'Control B, then:'],
  ['Move to another pane', 'Arrow keys'],
  ['Push the tab to a side', 'Shift + arrow'],
  ['Resize the pane', 'Option + arrow'],
  ['Zoom the pane, or go back', 'Z'],
  ['Make panes equal', '='],
  ['Next or previous tab', '] or ['],
  ['Close the tab', 'X'],
  ['Split to the right, or down', '| or -'],
  ['New chat', 'C'],
  ['Terminal', 'T'],
  ['Show or hide the sidebar', 'S'],
  ['Send Control B to a terminal', 'Control B'],
  ['Leave pane keys', 'Escape'],
  ['Everywhere', ''],
  ['Find anything', 'Command K'],
  ['Next part of the window', 'F6'],
  ['Send a message', 'Enter'],
  ['New line in a message', 'Shift + Enter'],
];
