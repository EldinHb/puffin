import { createHash, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { lstat, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import type { AgentTool, Contract, ToolTurn } from '../plugin-api/index.ts';
import { addsOf, PRODUCT, ProblemError, type Chat, type Finding, type Manifest, type Place, type PluginProposal, type Project } from '../protocol/index.ts';
import { readFolder, shown, type PluginFiles } from '../system/plugin-files.ts';
import { entriesOf, git, settingsOf, type Entry } from './git.ts';
import type { OutsidePlugins } from './outside-plugins.ts';
import { logFault } from './log.ts';
import { realPath } from './paths.ts';
import { checkPlugin } from './plugin-folder.ts';
import { addProject } from './projects.ts';
import { repository, trustRepository } from './repositories.ts';
import { checkExample, type Previews } from './previews.ts';
import { shellEnv } from './shell-env.ts';
import type { Store } from './store.ts';
import { lookAtCode } from './studio-check.ts';
import { docsOf, TOPICS, type Topic } from './studio-docs.ts';

// Plugin Studio. A plugin that is being made is an ordinary project with a small repository of its own: its chats have
// copies, changes, rewind and Accept like all others. Beside that its agents get tools that know the interface, and
// what is in the copy of a chat can be installed, through the same window with rights as any plugin.

/** Short, because the names of its tools for agents begin with it, and those cannot be long. */
const LONGEST_ID = 20;
const OF_PUFFIN: [string, string][] = [['user.name', PRODUCT], ['user.email', 'puffin@localhost'], ['commit.gpgsign', 'false'], ['core.autocrlf', 'false']];

/** Every agent in the project gets it, and the user can change it. */
const NOTES = `This project is a plugin for ${PRODUCT}, the program in which you work now.`;
/** Only for agents that have the tools. In a project of an earlier version it is a part of the notes. */
const ABOUT_TOOLS = `You have tools for it: studio_docs says how a plugin is made and exactly what it can ask of ${PRODUCT}, so look there and do not guess. Before you say that it is ready, use studio_check and studio_try, compare what the plugin gives with what the user asked, and repair what is wrong. The user installs it with a button; you cannot.`;

const WITHOUT_TOOLS = `The agent that leads your team has tools that say how a plugin is made and that check and try it, and you do not. Ask it what you need to know of ${PRODUCT}, and do not guess.`;

export class Studio {
  constructor(
    private readonly store: Store,
    private readonly folderOf: (place: Place) => Promise<{ folder: string }>,
    private readonly outside: OutsidePlugins,
    /** Where the repositories are. Not in Puffin's data folder, because agents may not see that one. */
    private readonly folder: string,
    private readonly reserved: { id: string; name: string }[],
    private readonly contracts: Record<string, Contract>,
    private readonly previews: () => Previews,
  ) {}

  /** A project for a new plugin, or for one that is in use. One that was made here goes on in its own project, and of any other it makes a copy with a new id. */
  async start({ name: wanted, from }: { name: string; from: string | null }): Promise<string> {
    const base = from === null ? null : await this.outside.open(from);
    const known = base && this.store.projects().find((one) => one.studio === from && this.placeOf(one) === base.origin.address);
    if (known) {
      await this.nameAuthor(known.id);
      return known.id;
    }

    // The first words of the user are its name until it gets a better one, and those can be “Make Puffin look like…”.
    const isRefused = (one: string) => checkPlugin({ files: template(plainId(one), one), fault: null }, this.reserved).findings.some(({ level }) => level === 'error');
    const name = isRefused(wanted) ? 'My plugin' : wanted;
    const id = this.freeId(name);
    const files = base ? new Map(base.files) : template(id, name);
    if (base) files.set('plugin.json', Buffer.from(`${JSON.stringify({ ...(JSON.parse(files.get('plugin.json')!.toString()) as object), id, name, version: '1.0' }, null, 2)}\n`));

    const projectId = await addProject(this.store, await this.make(id, files));
    const project = this.store.project(projectId)!;
    this.store.putProject({ ...project, name, studio: id, notes: NOTES });
    const { id: repositoryId, brings } = repository(this.store, project.repositories[0]!.repositoryId);
    // All of it is Puffin's own. What others made can bring settings for agents, and then the user looks first, as with any folder.
    if (!base) await trustRepository(this.store, repositoryId, brings);
    await this.nameAuthor(projectId);
    return projectId;
  }

  /**
   * A commit needs a name, and who makes a plugin may never have used git. Then the repository of the plugin gets
   * Puffin's, only there, and loses it again when the user has one. Call it before a commit in a project. When this
   * does not work, git says what is wrong at that commit.
   */
  nameAuthor = (projectId: string) => this.setAuthor(projectId).catch((error: unknown) => logFault('naming who makes a plugin', error));

  private async setAuthor(projectId: string): Promise<void> {
    const project = this.store.project(projectId);
    if (!project?.studio) return;
    const folder = this.placeOf(project);
    if (folder !== realPath(join(this.folder, project.studio))) return; // The user took another one in.
    const [settings, { EMAIL }] = await Promise.all([settingsOf(folder), shellEnv()]);
    for (const [name, value] of OF_PUFFIN.slice(0, 2)) {
      const isTheirs = (name === 'user.email' && !!EMAIL) || settings.some((one) => one.name === name && one.value && !['local', 'worktree'].includes(one.scope));
      const own = settings.findLast((one) => one.name === name && one.scope === 'local')?.value;
      if (!isTheirs && !own) await git(folder, ['config', '--local', name, value]);
      if (isTheirs && own === value) await git(folder, ['config', '--local', '--unset-all', name]);
    }
  }

  /** What is in the copy of this chat, for the window with rights. `installPlugin` takes it. */
  async look(chatId: string): Promise<PluginProposal> {
    const { chat, project } = this.studioOf(chatId);
    const got = await this.filesOf(chat);
    const { findings } = this.checked(project, got);
    return this.outside.propose({ kind: 'folder', address: this.placeOf(project), branch: null }, { ...got, commit: null }, findings);
  }

  /** For the preview: the files as they are now, with all that is wrong. */
  async read(chatId: string) {
    const { chat, project } = this.studioOf(chatId);
    const got = await this.filesOf(chat);
    return { got, ...this.checked(project, got, true) };
  }

  /** What the agent of this chat hears about its project. The tools are not for a worker, as those of plugins are not. */
  notesFor({ projectId, byItself, lead }: Chat): string | null {
    const { notes, studio } = this.store.project(projectId) ?? {};
    if (!studio) return notes ?? null;
    return [notes?.replace(ABOUT_TOOLS, '').trim(), !byItself && (lead ? WITHOUT_TOOLS : ABOUT_TOOLS)].filter(Boolean).join('\n\n') || null;
  }

  /** For agents that work on a plugin. */
  toolsFor(chatId: string, turn: ToolTurn): AgentTool[] {
    const chat = this.store.chat(chatId);
    const project = chat && this.store.project(chat.projectId);
    if (!chat || chat.byItself || chat.lead || !project?.studio) return [];
    const step = (action: 'read' | 'other', title: string, output: string, state: 'done' | 'failed' = 'done', picture: string | null = null) =>
      turn.step(`studio ${randomUUID()}`, { action, title, detail: null, output, state, ...(picture && { picture }) });
    turn.signal.addEventListener('abort', () => this.previews().leave(chatId), { once: true });
    return [
      {
        name: 'studio_docs',
        description: `How a plugin for ${PRODUCT} is made. Read “start” first. Under “calls” is what a plugin can ask of ${PRODUCT}; with a name, such as “git.log”, you get exactly what that takes and gives.`,
        input: { topic: z.enum(TOPICS), name: z.string().nullable().default(null).describe('Only with “calls”: one of them.') },
        call: ({ topic, name }: { topic: Topic; name: string | null }) => {
          const text = docsOf(topic, name, this.contracts);
          step('read', `Read how plugins work: ${name ?? topic}`, text);
          return Promise.resolve(text);
        },
      },
      {
        name: 'studio_check',
        description: 'Checks the plugin as it is in your folder now: plugin.json, names, rights too few or too many, contrast and imports. It also says what the user and their agents get of it. Use it after your changes. With an error the plugin cannot be installed.',
        input: {},
        call: async () => {
          const got = await this.filesOf(chat);
          const { manifest, findings } = this.checked(project, got, true);
          if (manifest) findings.push(...leftOver(manifest, got.files));
          const isGood = !findings.some(({ level }) => level === 'error');
          const text = findings.map(({ level, where, message }) => `${level}${where && ` ${where}`}: ${message}`).join('\n') || 'Nothing is wrong. The user can install it.';
          const all = [text, isGood && findings.length > 0 && 'Repair the warnings too: the user sees them beside the plugin.', manifest && givesNow(manifest)].filter(Boolean).join('\n\n');
          step('other', 'Check the plugin', all, isGood ? 'done' : 'failed');
          return all;
        },
      },
      {
        name: 'studio_try',
        description: 'Uses the plugin as it is in your folder now, with the made-up answers of example.json. “open” shows a panel (the .html file) with a picture of it, and says what is on it, with a number for all that can be clicked or typed in, and the errors of its code. “picture” shows you how the panel looks now, in light and dark: use it after every change of how something looks, and repair what is ugly, cut off or hard to read. “click” and “type” do something there. “run” has the code do a tool or a command. “theme” shows you the theme on pieces of Puffin, in light and dark. Use it after a change, to see that it works.',
        input: {
          do: z.enum(['open', 'look', 'picture', 'click', 'type', 'run', 'theme']),
          file: z.string().nullable().default(null).describe('For “open”: the .html file. Without it, the first panel of the plugin.'),
          number: z.number().int().min(1).nullable().default(null).describe('For “click” and “type”: the number of the element, from the last look.'),
          text: z.string().max(10_000).nullable().default(null).describe('For “type”: what is in the field after it. Of a list: the choice.'),
          name: z.string().nullable().default(null).describe('For “run”: the name of the tool, or the id of the command.'),
          input: z.record(z.string(), z.unknown()).default({}).describe('For “run”: what the tool gets.'),
        },
        call: async (given: Tried) => {
          const title = titleOf(given);
          try {
            const { text, isGood, picture } = await this.tryOut(chatId, given, turn.signal);
            step('other', title, text, isGood ? 'done' : 'failed', picture);
            return { text, picture };
          } catch (error) {
            if (error instanceof ProblemError) step('other', title, error.message, 'failed');
            throw error;
          }
        },
      },
    ];
  }

  private async tryOut(chatId: string, { do: does, file, number, text, name, input }: Tried, signal: AbortSignal): Promise<{ text: string; isGood: boolean; picture: string | null }> {
    const missing = (what: string) => new ProblemError('invalid', `“${does}” needs “${what}”.`);
    if (does === 'run') {
      if (!name) throw missing('name');
      const value = await this.previews().tryCode(chatId, name, input);
      return { text: typeof value === 'string' ? value : JSON.stringify(value ?? null, null, 2), isGood: true, picture: null };
    }
    const first = does === 'open' && !file ? await this.firstPanel(chatId) : file;
    if (does === 'open' && !first) throw missing('file');
    if ((does === 'click' || does === 'type') && number === null) throw missing('number');
    if (does === 'type' && text === null) throw missing('text');
    if (does === 'theme') {
      const did = await this.previews().tryTheme(chatId, signal);
      if (!did) throw new ProblemError('invalid', 'plugin.json has no "theme".');
      return { picture: did.picture, text: did.problem ?? 'The picture has pieces of Puffin in this theme, in light at the left and in dark at the right. Do both look as the user asked, and good? The "parts" of a theme are not in it.', isGood: !did.problem };
    }
    const { page, problem, errors, picture } = await this.previews().try(chatId, does === 'open' ? { do: does, file: first! } : does === 'look' || does === 'picture' ? { do: does } : does === 'click' ? { do: does, number: number! } : { do: does, number: number!, text: text! }, signal);
    return { picture, text: [problem, picture && 'The picture has the panel in light at the left and in dark at the right.', errors.length && `Errors of its code:\n${errors.join('\n')}`, page ? `On the panel now:\n${page}` : 'The panel is empty.'].filter(Boolean).join('\n\n'), isGood: !problem && !errors.length };
  }

  private async firstPanel(chatId: string): Promise<string | null> {
    const { manifest } = checkPlugin(await this.filesOf(this.studioOf(chatId).chat), this.reserved);
    return [...(manifest?.tabs ?? []), ...(manifest?.categories ?? [])].find(({ panel }) => panel)?.panel ?? null;
  }

  /** What the checker of any plugin does not say. With `isWhole` that is there too. */
  private checked({ studio }: Project, got: Work, isWhole = false): { manifest: Manifest | null; findings: Finding[] } {
    const { manifest, findings } = checkPlugin(got, this.reserved);
    return {
      manifest,
      findings: [
        ...(isWhole ? findings : []),
        ...(manifest && manifest.id !== studio ? [{ level: 'error' as const, where: 'plugin.json: id', message: `This has to stay “${studio}”, because the plugin is known by it.` }] : []),
        ...(manifest ? [...lookAtCode(manifest, got.files, this.contracts), ...checkExample(got.files, this.contracts)] : []),
        ...missed(got),
      ],
    };
  }

  /** Refuses a chat that is not about a plugin. */
  known = (chatId: string) => this.studioOf(chatId).chat.id;

  private studioOf(chatId: string): { chat: Chat; project: Project } {
    const chat = this.store.chat(chatId);
    const project = chat && this.store.project(chat.projectId);
    if (!chat || !project?.studio) throw new ProblemError('invalid', 'This chat is not about a plugin.');
    return { chat, project };
  }

  /**
   * The plugin as it is in the copy of this chat. What git ignores is no part of it, such as `node_modules`, and
   * neither is what came from the folder of the user, which Puffin has git ignore in a copy, or what the setup made.
   */
  private async filesOf(chat: Chat): Promise<Work> {
    const folder = await this.workOf(chat);
    const ignored = (await git(folder, ['ls-files', '-z', '--others', '--ignored', '--exclude-standard', '--directory'])).split('\0').filter(Boolean);
    const { made, changed } = await this.ofSetup(chat, folder);
    const leftOut = [...ignored, ...made];
    return { ...(await readFolder(folder, new Set(leftOut.map((path) => path.replace(/\/$/, '').normalize('NFC'))))), leftOut, changed };
  }

  /** Files that are as the setup of the copy left them: new ones, and others that it changed or deleted. A result leaves that out, unless the user has the same by now. */
  private async ofSetup({ id, repositories }: Chat, folder: string): Promise<{ made: string[]; changed: string[] }> {
    const made: string[] = [];
    const changed: string[] = [];
    const [began, setup] = ['began', 'setup'].map((when) => this.store.checkpointIn(repositories[0]!.repositoryId, id, `${when}-${id}`));
    if (!began || !setup) return { made, changed };
    const ofUser = { repository: repository(this.store, repositories[0]!.repositoryId).folder, commit: 'HEAD' };
    const [before, after, now] = await Promise.all([began, setup, ofUser].map((one) => entriesOf(one.repository, one.commit))) as [Map<string, Entry>, Map<string, Entry>, Map<string, Entry>];
    for (const path of new Set([...before.keys(), ...after.keys()])) {
      const oid = after.get(path)?.oid;
      if (oid === before.get(path)?.oid || oid === now.get(path)?.oid || !(await isStill(join(folder, path), oid))) continue;
      (before.has(path) ? changed : made).push(path);
    }
    return { made, changed };
  }

  private async workOf(chat: Chat): Promise<string> {
    const { repositoryId } = chat.repositories[0]!;
    return (await this.folderOf(chat.worksInFolder ? { kind: 'own', repositoryId } : { kind: 'copy', chatId: chat.id, repositoryId })).folder;
  }

  private readonly placeOf = ({ repositories }: Project) => realPath(repository(this.store, repositories[0]!.repositoryId).folder);

  private freeId(name: string): string {
    const plain = plainId(name);
    const isFree = (id: string) => !this.outside.has(id) && !this.reserved.some((one) => one.id === id) && !existsSync(join(this.folder, id));
    for (let number = 1; ; number++) {
      const id = number === 1 ? plain : `${plain}-${number}`;
      if (isFree(id)) return id;
    }
  }

  /** The repository with its first commit, as a whole or not at all. */
  private async make(id: string, files: Map<string, Buffer>): Promise<string> {
    await mkdir(this.folder, { recursive: true, mode: 0o700 });
    const making = join(this.folder, `.part-${randomUUID()}`);
    const place = join(this.folder, id);
    try {
      await mkdir(making, { mode: 0o700 });
      for (const [path, text] of files) {
        await mkdir(dirname(join(making, path)), { recursive: true });
        await writeFile(join(making, path), text);
      }
      await git(making, ['init', '--quiet', '--template=', '--initial-branch=main', '.']);
      await git(making, ['add', '--all', '--force'], { settings: OF_PUFFIN });
      await git(making, ['commit', '--quiet', '--message', 'Begin this plugin'], { settings: OF_PUFFIN });
      await rename(making, place);
      return place;
    } catch (error) {
      await rm(making, { recursive: true, force: true }).catch(() => {});
      throw error;
    }
  }
}

/** Whether this is an ordinary file with what git knows by this name. Without a name: whether it is not there. */
async function isStill(path: string, oid: string | undefined): Promise<boolean> {
  const about = await lstat(path).catch(() => null);
  if (oid === undefined) return !about;
  if (!about?.isFile()) return false;
  const text = await readFile(path);
  return createHash(oid.length === 40 ? 'sha1' : 'sha256').update(`blob ${text.length}\0`).update(text).digest('hex') === oid;
}

type Work = PluginFiles & { /** Folders end with a `/`. */ leftOut: string[]; /** By the setup. */ changed: string[] };

/** What the plugin names and does not have, because it is left out, and what it has and Accept leaves out. */
function missed({ files, leftOut, changed }: Work): Finding[] {
  const texts = [...files].flatMap(([path, text]) => (/\.(json|html|js|mjs|css|svg|md)$/i.test(path) ? [[path, text.toString()] as const] : []));
  const names = `${changed.slice(0, 3).map(shown).join(', ')}${changed.length > 3 ? ` and ${changed.length - 3} more` : ''}`;
  const ofSetup: Finding[] = changed.length ? [{ level: 'warning', where: shown(changed[0]!), message: `${names} ${changed.length === 1 ? 'is' : 'are'} as the setup of the project left ${changed.length === 1 ? 'it' : 'them'}. Accept leaves that out.` }] : [];
  return [...ofSetup, ...leftOut.flatMap((path): Finding[] => {
    const isNamed = new RegExp(`(^|[^\\w.-])${path.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}${path.endsWith('/') ? '' : '(?![\\w-])'}`);
    const by = texts.flatMap(([name, text]) => (text.includes(path) && isNamed.test(text) ? [name] : []));
    return by.length ? [{ level: 'warning', where: shown(path), message: `This is no part of the plugin, and ${by.slice(0, 3).map(shown).join(', ')} ${by.length === 1 ? 'names' : 'name'} it. Git ignores it here, or it came with the setup of the project. Take it out of .gitignore, or do without it.` }] : [];
  })];
}

const UNSAID = 'A new plugin.';

/** What is still of the example with which each plugin begins. */
function leftOver({ description, name, tabs }: Manifest, files: Map<string, Buffer>): Finding[] {
  const warn = (where: string, message: string): Finding => ({ level: 'warning', where, message });
  return [
    ...(description === UNSAID ? [warn('plugin.json', `The name “${name}” and the description are still those from before anybody knew what it would be. Give it a short name of one to three words, also for its tab and command, and say in one line what it does.`)] : []),
    ...(tabs.some(({ panel }) => panel && files.get(panel)?.toString() === PAGE) ? [warn('main.html', 'This is still the example. Make it into what the user asked, or take the tab, its command, main.html and main.js out.')] : []),
  ];
}

/** So that nobody says that a plugin does what it does not. */
const givesNow = (manifest: Manifest) =>
  `What the user gets of it now:\n${addsOf(manifest, null).map(({ text }) => `- ${text}`).join('\n')}\n${manifest.agent?.tools.length || manifest.agent?.skills.length ? '' : '- Nothing for their agents: that needs "agent" in plugin.json\n'}Is that all that they asked?`;

interface Tried {
  do: 'open' | 'look' | 'picture' | 'click' | 'type' | 'run' | 'theme';
  file: string | null;
  number: number | null;
  text: string | null;
  name: string | null;
  input: Record<string, unknown>;
}

const titleOf = ({ do: does, file, number, name }: Tried) =>
  does === 'theme' ? 'Look at a picture of the theme' : does === 'open' ? `Try ${file ?? 'a panel'}` : does === 'look' ? 'Look at the panel' : does === 'picture' ? 'Look at a picture of the panel' : does === 'run' ? `Try ${name ?? 'the code'}` : `${does === 'click' ? 'Click' : 'Type'} in the panel (${number ?? '?'})`;

function plainId(name: string): string {
  const all = name.normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^[^a-z]+/, '').replace(/-+$/, '');
  if (all.length <= LONGEST_ID) return all || 'plugin';
  const cut = all.slice(0, LONGEST_ID + 1);
  return cut.includes('-') ? cut.slice(0, cut.lastIndexOf('-')) : all.slice(0, LONGEST_ID);
}

/** Small, and it works: a tab that keeps a list. */
function template(id: string, name: string): Map<string, Buffer> {
  const about = {
    id, name, description: UNSAID, version: '1.0', api: 1,
    tabs: [{ id: 'main', name: name.slice(0, 40), icon: 'extension', isInPlus: true, panel: 'main.html' }],
    commands: [{ id: 'open', name: `Open ${name.slice(0, 40)}`, icon: 'extension', opens: 'main' }],
  };
  return new Map([['plugin.json', `${JSON.stringify(about, null, 2)}\n`], ['main.html', PAGE], ['main.js', SCRIPT], ['example.json', '{\n  "answers": []\n}\n']].map(([path, text]) => [path!, Buffer.from(text!)]));
}

const PAGE = `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<title>My plugin</title>
<link rel="stylesheet" href="puffin/kit.css">
<script type="module" src="puffin/kit.js"></script>
<script type="module" src="main.js"></script>
<h1>It works</h1>
<p>Ask the agent for what you want here.</p>
<form>
  <label>Something to remember <input name="text" required></label>
  <button class="main">Add</button>
</form>
<p-notice kind="bad" hidden></p-notice>
<ul></ul>
<p-empty>Nothing here yet.</p-empty>
</html>
`;

const SCRIPT = `const form = document.querySelector('form');
const list = document.querySelector('ul');
const notice = document.querySelector('p-notice');
const empty = document.querySelector('p-empty');
let all = [];

/** Says what went wrong, and gives the value or undefined. */
function valueOf(reply) {
  notice.hidden = reply.ok;
  if (!reply.ok) notice.textContent = reply.problem.message;
  return reply.value;
}

function show() {
  list.replaceChildren(...all.map((text) => Object.assign(document.createElement('li'), { textContent: text })));
  empty.hidden = all.length > 0;
}

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  const next = [...all, form.elements.text.value];
  if (!valueOf(await puffin.call('puffin', 'keep', { key: 'all', value: next }))) return;
  all = next;
  form.reset();
  show();
});

all = valueOf(await puffin.call('puffin', 'kept', { key: 'all' }))?.value ?? [];
show();
`;
