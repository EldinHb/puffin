import type { Contract } from '../plugin-api/index.ts';
import { isMissing, locate, locateContent } from '../plugins/paths.ts';
import { startsSomething } from '../plugins/git/sensitive.ts';
import { askedBy, holdsKeys, ProblemError, type From, type Manifest, type Permission, type Place } from '../protocol/index.ts';
import type { Store } from './store.ts';

// The one place that decides what a plugin from outside may ask of the built-in ones. What is not in the
// list here is refused, also when its contract names a right: whoever adds a call has to think of it here.

type Given = Record<string, unknown>;
type May = (path: string) => boolean;

interface Open {
  /** Paths whose content or name it gets, and paths that it changes. Each has to be one that the user agreed to. */
  reads?: (given: Given) => string[];
  changes?: (given: Given) => string[];
  /** A folder that it lists. */
  lists?: (given: Given) => string;
  /** Paths that only may not hold keys, because the right is about the whole repository. */
  shows?: (given: Given) => string[];
  /** Leaves out of an answer what it may not know. `at` is where the listed folder really is. */
  cut?: (value: never, may: { read: May; hold: May }, at: string) => unknown;
  /** What else is wrong, in words. */
  refuses?: (given: Given) => string | null;
}

const path = ({ path }: Given) => [path as string];

const OPEN: Record<string, Open> = {
  'files.find': { cut: ({ paths }: { paths: string[] }, { read }) => ({ paths: paths.filter(read) }) },
  'files.file': { reads: path },
  'files.folder': {
    lists: ({ path }) => path as string,
    cut: ({ entries }: { entries: { name: string; kind: string }[] }, { read, hold }, at) => ({ entries: entries.filter(({ name, kind }) => (kind === 'folder' ? hold : read)(at ? `${at}/${name}` : name)) }),
  },
  'files.write': { changes: path },
  'files.makeFolder': { changes: path },
  'files.move': { changes: ({ path, to }) => [path as string, to as string] },
  'files.remove': { changes: path },
  'search.results': { cut: (value: { type: string; found?: { path: string }[] }, { read }) => (value.found ? { ...value, found: value.found.filter(({ path }) => read(path)) } : value) },
  'git.state': {},
  'git.log': {},
  'git.branches': {},
  'git.diff': { shows: path },
  'git.stage': { shows: ({ paths }) => paths as string[] },
  'git.account': {},
  'git.issues': {},
  'git.pulls': {},
  // A link can lead to every repository that the user can read.
  'git.read': { refuses: ({ link }) => (/^#?\d{1,9}$/.test(link as string) ? null : 'A plugin can only read an issue or pull request of the project, by its number.') },
};

const no = (message: string, fix = 'Its author can ask for this right in plugin.json, and then you decide.') => new ProblemError('no-access', message, fix);

export class Gate {
  private readonly rights: Map<Permission, Set<string>>;

  constructor(
    private readonly store: Store,
    private readonly folderOf: (place: Place) => { folder: string } | Promise<{ folder: string }>,
    private readonly manifest: Manifest,
    private readonly from: From,
  ) {
    this.rights = askedBy(manifest.permissions);
  }

  has(permission: Permission) {
    if (!this.rights.has(permission)) throw no(`${this.manifest.name} did not ask for the right “${permission}”.`);
  }

  /** Exactly which sites or commands the user agreed to. */
  which(permission: Permission): ReadonlySet<string> {
    this.has(permission);
    return this.rights.get(permission)!;
  }

  /** Refuses, or gives what looks at every answer on its way back. */
  async open(pluginId: string, name: string, { permission }: Contract['calls'][string] | Contract['topics'][string], params: unknown): Promise<(value: unknown) => Promise<unknown>> {
    const key = `${pluginId}.${name}`;
    if (permission === null || !Object.hasOwn(OPEN, key)) throw no(`No plugin can use “${key}”.`, 'Do this in Puffin yourself.');
    this.has(permission);
    const given = params as Given;
    const open = OPEN[key]!;
    const wrong = open.refuses?.(given);
    if (wrong) throw no(wrong, 'Look at it in Puffin itself.');
    const places = this.placesOf(given, permission.endsWith(':write'));
    const look = async () => {
      for (const place of places) await this.look(open, given, place);
      return open.lists ? this.realOf(places[0]!, open.lists(given)) : '';
    };
    await look();
    return async (value) => {
      // A link can lead elsewhere by now.
      const at = open.reads || open.lists ? await look() : '';
      if (!open.cut) return value;
      const may = { read: (one: string) => this.may('files:read', one), hold: (one: string) => this.mayHold(one) };
      const cut = open.cut(value as never, may, at);
      return open.lists && at !== open.lists(given) ? open.cut(cut as never, may, open.lists(given)) : cut;
    };
  }

  private async look({ reads, changes, lists, shows }: Open, given: Given, place: Place) {
    for (const [list, right] of [[reads, 'files:read'], [changes, 'files:write']] as const) {
      for (const one of list?.(given) ?? []) {
        for (const path of [one, await this.realOf(place, one), await this.realOf(place, one, false)]) if (!this.may(right, path)) throw no(`${this.manifest.name} may not ${right === 'files:read' ? 'read' : 'change'} ${path}.`);
      }
    }
    for (const one of shows?.(given) ?? []) if (holdsKeys(one)) throw no(`${one} often holds keys, so no plugin gets it from git.`, 'Look at it in Puffin itself.');
    if (lists) for (const path of [lists(given), await this.realOf(place, lists(given))]) if (!this.mayHold(path)) throw no(`${this.manifest.name} may not look in ${path || 'this folder'}.`);
  }

  /** Where it is, at the end of all links. What is not there yet is where it was asked. */
  private async realOf(place: Place, path: string, follows = true): Promise<string> {
    if (path === '') return '';
    const { folder } = await this.folderOf(place);
    try {
      return (await (follows ? locateContent : locate)(folder, path)).path;
    } catch (error) {
      if (isMissing(error)) return path;
      throw error;
    }
  }

  /** Only of the project in which the user has it open. */
  private placesOf(given: Given, isChange: boolean): Place[] {
    const { place, places, repositoryId } = given as { place?: Place; places?: Place[]; repositoryId?: string | null };
    const all = places ?? (place ? [place] : repositoryId ? [{ kind: 'own' as const, repositoryId }] : []);
    const project = this.from.projectId === null ? undefined : this.store.project(this.from.projectId);
    for (const one of all) {
      const known = project?.repositories.find((other) => other.repositoryId === one.repositoryId);
      const isHere = one.kind === 'own' ? known !== undefined : this.chat(one.chatId) !== undefined;
      if (!isHere) throw no(`${this.manifest.name} is not open in the project of these files.`, 'Open it there.');
      if (isChange && one.kind === 'copy') throw no('These are the files of a chat. Only its agent changes them.', 'Ask it in the chat.');
      if (isChange && known?.access !== 'change') throw no('Nothing may change in this repository, in this project.', 'You can allow that in the settings of the project.');
    }
    if (!all.length) throw no(`${this.manifest.name} has to say in which repository.`, 'Its author has to repair this.');
    return all;
  }

  /** One of this project. */
  chat(chatId: string) {
    const chat = this.store.chat(chatId);
    return chat && chat.projectId === this.from.projectId ? chat : undefined;
  }

  private may(right: 'files:read' | 'files:write', path: string): boolean {
    const which = this.rights.get(right);
    if (!which || (right === 'files:write' && startsSomething(path))) return false;
    // An exact name counts for keys too, because the user read that name.
    return which.has(path) || (!holdsKeys(path) && [...which].some((one) => patternOf(one).test(path)));
  }

  /** Whether something that it may read can be in this folder. */
  private mayHold(folder: string): boolean {
    const names = folder === '' ? [] : folder.split('/');
    return [...(this.rights.get('files:read') ?? [])].some((one) => {
      const parts = one.split('/');
      for (const [index, name] of names.entries()) {
        if (parts[index] === '**') return true;
        if (index >= parts.length - 1 || !patternOf(parts[index]!).test(name)) return false;
      }
      return true;
    });
  }
}

/** `*` is a part of one name, and `**` any folders, also none. At the end it is everything below. */
export function patternOf(path: string): RegExp {
  const parts = path.split('/');
  const text = parts.map((part, index) => {
    const isLast = index === parts.length - 1;
    if (part === '**') return isLast ? '.+' : '(?:[^/]+/)*';
    return part.split(/\*+/).map((one) => one.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('[^/]*') + (isLast ? '' : '/');
  });
  return new RegExp(`^${text.join('')}$`, 'su');
}

/** For a test: what is open to plugins from outside. */
export const openToOthers = () => Object.keys(OPEN);
