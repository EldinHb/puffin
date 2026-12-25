import { execFile } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join } from 'node:path';
import { promisify } from 'node:util';
import { settingsFolders } from '../folder.ts';
import { logFault } from '../log.ts';
import { isInside, realPath } from '../paths.ts';
import type { ClaudeProgram } from './claude-program.ts';
import { hasNoHooks, ownPlugins, settingsFolder } from './claude-settings.ts';

// Skills, commands and helper agents: of the user, of the project, and of enabled plugins, and the MCP
// servers of the last two. `claude` gets copies in a folder for one turn. A copy keeps what the text
// says and drops hooks, MCP servers and permission modes from its head. What a skill allows by itself
// counts for the user's own ones, and not for those of a project.

/** What may stay in the head of a file. A field that is new in `claude` does nothing until it is added. */
const SKILL_FIELDS = new Set([
  'name', 'description', 'when_to_use', 'when-to-use', 'argument-hint', 'arguments', 'model', 'effort', 'context', 'agent', 'paths',
  'user-invocable', 'disable-model-invocation', 'version', 'license', 'metadata',
]);
const OWN_SKILL_FIELDS = new Set([...SKILL_FIELDS, 'allowed-tools']);
const AGENT_FIELDS = new Set(['name', 'description', 'tools', 'disallowedTools', 'model', 'effort', 'maxTurns', 'color', 'skills']);

const MAX_FILE = 256 * 1024;
const MOST = 500;
const PREFIX = 'puffin-skills-';
/** Skills that come with the user's account. In a terminal they have this name too. */
const SYNCED = 'anthropic-skills';

export interface Extras {
  /** In the place of the project's own folder for `claude`. */
  root: string;
  plugins: string[];
  /** Of the user's plugins, as in Claude settings. */
  hooks: Record<string, unknown[]>;
  remove(): void;
}

/** For a turn that Puffin runs by itself: nothing of the user or the project. */
export function noExtras(): Extras {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), PREFIX)));
  return { root, plugins: [], hooks: {}, remove: () => rmSync(root, { recursive: true, force: true, maxRetries: 3 }) };
}

export async function gatherExtras(program: ClaudeProgram, folder: string, projectSettings: string[], servers: Record<string, unknown>, workFolder = folder, beside: string[] = []): Promise<Extras> {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), PREFIX)));
  const remove = () => rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  try {
    const own = settingsFolder(program.env);
    const from = settingsFolders(folder).map((one) => join(one, '.claude')).reverse(); // The nearest wins.
    const top = settingsFolders(folder)[0]!;
    const copy = new Copier(join(root, '.claude'), null);
    // As in a terminal: a skill of the user goes before one of the project, a helper agent the other way round.
    copy.skills(join(own, 'skills'), null);
    for (const one of from) copy.skills(join(one, 'skills'), top);
    copy.texts('commands', join(own, 'commands'), null);
    for (const one of from) copy.texts('commands', join(one, 'commands'), top);
    for (const one of from) copy.texts('agents', join(one, 'agents'), top);
    copy.texts('agents', join(own, 'agents'), null);
    // Those of the other repositories in the chat come last: a name that is taken stays what it is.
    for (const other of beside) {
      const [top] = settingsFolders(other);
      for (const one of settingsFolders(other).reverse()) {
        copy.skills(join(one, '.claude/skills'), top!);
        for (const kind of ['commands', 'agents'] as const) copy.texts(kind, join(one, '.claude', kind), top!);
      }
    }

    if (Object.keys(servers).length) writeFileSync(join(root, '.mcp.json'), JSON.stringify({ mcpServers: servers }).replaceAll(/\$\{CLAUDE_PROJECT_DIR(:-[^}]*)?\}/g, () => inJson(workFolder)));

    const plugins: string[] = [];
    const hooks: Extras['hooks'] = {};
    const plugin = (name: string, fill: (copier: Copier) => void, source: string | null, isOwn = true) => {
      const to = join(root, 'plugins', String(plugins.length));
      mkdirSync(join(to, '.claude-plugin'), { recursive: true });
      writeFileSync(join(to, '.claude-plugin/plugin.json'), JSON.stringify({ name }));
      fill(new Copier(to, source, isOwn));
      plugins.push(to);
    };
    const chosen = ownPlugins(program.env);
    const turnedOnByProject = (id: string) => chosen[id] !== true && projectSettings.some((text) => (JSON.parse(text) as { enabledPlugins?: Record<string, unknown> }).enabledPlugins?.[id] === true);
    for (const { id, name, path } of await enabledPlugins(program, folder)) {
      const isOwn = !turnedOnByProject(id);
      plugin(name, (copier) => copyPlugin(copier, name, path), path, isOwn);
      if (!isOwn) continue;
      const programs = programsOf(path);
      writeFileSync(join(plugins.at(-1)!, '.mcp.json'), JSON.stringify({ mcpServers: programs.servers }).replaceAll('${CLAUDE_PLUGIN_ROOT}', () => inJson(path)));
      if (hasNoHooks(program.env)) continue;
      for (const [event, entries] of Object.entries(programs.hooks)) hooks[event] = [...(hooks[event] ?? []), ...entries];
    }
    const synced = join(own, 'skills/synced');
    if (list(synced).length) plugin(SYNCED, (copier) => list(synced).forEach((account) => copier.skills(join(synced, account), null)), null);
    return { root, plugins, hooks, remove };
  } catch (error) {
    remove();
    throw error;
  }
}

/** From turns that were cut off by a crash. */
export function removeOldExtras() {
  for (const name of list(tmpdir())) {
    if (!name.startsWith(PREFIX)) continue;
    const path = join(tmpdir(), name);
    // Another engine, as in a test, may be using a new one.
    if (Date.now() - (statSync(path, { throwIfNoEntry: false })?.mtimeMs ?? 0) > 24 * 3600_000) rmSync(path, { recursive: true, force: true });
  }
}

class Copier {
  private readonly done = new Set<string>();

  constructor(
    private readonly to: string,
    /** The real folder of a plugin, which its texts can name. */
    private readonly plugin: string | null,
    /** Of the user, or of a plugin that they turned on. */
    private readonly isOwn = true,
  ) {}

  /** Each folder in it with a SKILL.md. With a top, the text has to be inside that. */
  skills(folder: string, top: string | null) {
    for (const name of list(folder)) this.skill(name, join(folder, name), top);
  }

  skill(name: string, from: string, top: string | null) {
    const text = readText(join(from, 'SKILL.md'), top);
    if (text === null || !this.isNew(`skills/${name}`)) return;
    const to = join(this.to, 'skills', name);
    this.write(join(to, 'SKILL.md'), cleaned(text, this.skillFields(top)));
    // Its other files stay where they are. A skill inside it is not one that `claude` would list.
    for (const other of list(from)) if (!/^skill\.md$/i.test(other) && !other.startsWith('.')) symlinkSync(join(from, other), join(to, other));
  }

  /** All texts in a folder, also deeper, which gives them a longer name. */
  texts(kind: 'commands' | 'agents', folder: string, top: string | null, inside = '', depth = 0) {
    for (const name of list(folder)) {
      const from = join(folder, name);
      if (name.endsWith('.md')) this.text(kind, join(inside, name), from, top);
      else if (depth < 5 && statSync(from, { throwIfNoEntry: false })?.isDirectory()) this.texts(kind, from, top, join(inside, name), depth + 1);
    }
  }

  text(kind: 'commands' | 'agents', name: string, from: string, top: string | null) {
    const text = readText(from, top);
    if (text !== null && this.isNew(`${kind}/${name}`)) this.write(join(this.to, kind, name), cleaned(text, kind === 'agents' ? AGENT_FIELDS : this.skillFields(top)));
  }

  /** A project gives a top, and so does a plugin, whose texts have to stay inside it. */
  private skillFields(top: string | null) {
    return this.isOwn && (top === null || this.plugin !== null) ? OWN_SKILL_FIELDS : SKILL_FIELDS;
  }

  private isNew(name: string) {
    if (this.done.has(name.toLowerCase()) || this.done.size >= MOST) return false;
    this.done.add(name.toLowerCase());
    return true;
  }

  private write(path: string, text: string) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, this.plugin === null ? text : text.replaceAll('${CLAUDE_PLUGIN_ROOT}', this.plugin));
  }
}

const readJson = (path: string): Record<string, unknown> => {
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
  } catch {
    return {}; // A plugin may do without.
  }
};

/**
 * What a plugin starts by itself: its MCP servers and hooks. In its manifest these are named by a
 * file, written out, or a list of both. A hook gets to know where the plugin is.
 */
function programsOf(path: string) {
  const manifest = readJson(join(path, '.claude-plugin/plugin.json'));
  const all = (file: string, field: string) => {
    const given = manifest[field];
    const named = (Array.isArray(given) ? given : [given]).flatMap((one: unknown) =>
      typeof one === 'string' && isInside(path, realPath(join(path, one))) ? [readJson(join(path, one))] : typeof one === 'object' && one !== null ? [one as Record<string, unknown>] : [],
    );
    return [readJson(join(path, file)), ...named].map((one) => (one[field] ?? one) as Record<string, unknown>);
  };
  const servers = Object.assign({}, ...all('.mcp.json', 'mcpServers')) as Record<string, unknown>;
  const hooks: Extras['hooks'] = {};
  const seen = new Set<string>();
  for (const one of all('hooks/hooks.json', 'hooks')) {
    const text = JSON.stringify(one);
    if (seen.has(text)) continue; // The manifest may name the usual file once more.
    seen.add(text);
    for (const [event, entries] of Object.entries(one)) if (Array.isArray(entries)) hooks[event] = [...(hooks[event] ?? []), ...entries.map((entry) => inPlugin(path, entry))];
  }
  return { servers, hooks };
}

const inJson = (path: string) => JSON.stringify(path).slice(1, -1);

function inPlugin(path: string, entry: unknown): unknown {
  const { hooks } = (entry ?? {}) as { hooks?: unknown };
  if (!Array.isArray(hooks)) return entry;
  const placed = (hooks as { command?: unknown; args?: unknown; shell?: unknown }[]).map((hook) => {
    if (typeof hook?.command !== 'string') return hook;
    const fill = (text: string) => text.replaceAll('${CLAUDE_PLUGIN_ROOT}', () => path);
    if (Array.isArray(hook.args)) return { ...hook, command: fill(hook.command), args: hook.args.map((one) => fill(String(one))) };
    if (hook.shell === 'powershell') return { ...hook, command: fill(hook.command) };
    return { ...hook, command: `export CLAUDE_PLUGIN_ROOT='${path.replaceAll("'", "'\\''")}'\n${hook.command}` };
  });
  return { ...(entry as object), hooks: placed };
}

/** Its skills, commands and helper agents. Its language servers and workflows stay out. */
function copyPlugin(copier: Copier, name: string, path: string) {
  const manifest = readJson(join(path, '.claude-plugin/plugin.json'));
  const named = (kind: string) => {
    const given = manifest[kind];
    const paths = typeof given === 'string' ? [given] : Array.isArray(given) ? given.filter((one) => typeof one === 'string') : [];
    return [kind, ...paths].filter((one) => !isAbsolute(one)).map((one) => join(path, one)).filter((one) => isInside(path, realPath(one)));
  };
  for (const from of named('skills')) {
    if (readText(join(from, 'SKILL.md'), path) !== null) copier.skill(basename(from), from, path);
    else copier.skills(from, path);
  }
  copier.skill(name, path, path);
  for (const kind of ['commands', 'agents'] as const) {
    for (const from of named(kind)) {
      if (from.endsWith('.md')) copier.text(kind, basename(from), from, path);
      else copier.texts(kind, from, path);
    }
  }
}

interface Plugin {
  id: string;
  name: string;
  path: string;
}
let lastPlugins: { key: string; plugins: Plugin[] } | undefined;

/** Asks `claude` itself, which takes half a second. So only again when something was installed or switched. */
async function enabledPlugins({ path, env }: ClaudeProgram, folder: string): Promise<Plugin[]> {
  const own = settingsFolder(env);
  const files = [join(own, 'settings.json'), join(own, 'plugins/installed_plugins.json'), join(own, 'plugins'), join(own, 'plugins/synced')];
  for (const one of settingsFolders(folder)) files.push(join(one, '.claude/settings.json'), join(one, '.claude/settings.local.json'));
  const key = JSON.stringify([folder, files.map((file) => statSync(file, { throwIfNoEntry: false })?.mtimeMs)]);
  if (lastPlugins?.key !== key) {
    try {
      const { stdout } = await promisify(execFile)(path, ['plugin', 'list', '--json'], { cwd: folder, env, timeout: 15_000, maxBuffer: 16 * 1024 * 1024 });
      const found = JSON.parse(stdout) as { id?: string; enabled?: boolean; installPath?: string }[];
      const plugins = found.flatMap(({ id, enabled, installPath }) => (enabled && id && installPath ? [{ id, name: id.split('@')[0]!, path: installPath }] : []));
      lastPlugins = { key, plugins };
    } catch (error) {
      logFault('asking which plugins there are', error); // Then there are only the other skills.
      return [];
    }
  }
  return lastPlugins.plugins;
}

/** Null when there is no such file, or when it is not one that we want to read. */
function readText(path: string, top: string | null): string | null {
  try {
    const real = realpathSync.native(path);
    const stat = statSync(real);
    return stat.isFile() && stat.size <= MAX_FILE && (top === null || isInside(realpathSync.native(top), real)) ? readFileSync(real, 'utf8') : null;
  } catch {
    return null;
  }
}

/** The same text, with only these fields in its head. A head that we cannot read is left out as a whole. */
export function cleaned(given: string, fields: Set<string>): string {
  const text = given.replace(/^\uFEFF/, '').replace(/\r\n?|[\u0085\u2028\u2029]/g, '\n');
  const [, head, body] = /^\s*---[ \t]*\n([^]*?)\n?---[ \t]*(?:\n([^]*))?$/.exec(text) ?? [];
  const kept: string[] = [];
  let keeps = false;
  for (const line of (head ?? '').split('\n')) {
    const field = /^([\w-]+)[ \t]*:(?=\s|$)/.exec(line)?.[1];
    // A line further in, or an item of a list, belongs to the field above it. Anything else is not for us.
    if (field) keeps = fields.has(field);
    else if (!/^(\s|- |$)/.test(line)) keeps = false;
    if (keeps) kept.push(field === 'tools' ? line.replace(/\([^)]*\)/g, '') : line);
  }
  // Always a head of our own, so that nothing further on is taken for one.
  return `---\n${kept.join('\n')}\n---\n\n${head === undefined ? text : (body ?? '')}`;
}

export { AGENT_FIELDS, OWN_SKILL_FIELDS, SKILL_FIELDS };

function list(folder: string): string[] {
  try {
    return readdirSync(folder).sort();
  } catch {
    return [];
  }
}
