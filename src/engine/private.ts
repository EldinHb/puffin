import { existsSync, readdirSync } from 'node:fs';
import { mkdir, mkdtemp, rm, symlink } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { delimiter, dirname, isAbsolute, join, relative } from 'node:path';
import { KEY_PLACES } from './agents/claude-tools.ts';
import { isInside, realPath } from './paths.ts';
import { cannotOpenPort, portOf, type Listener } from './ports.ts';
import type { Refused } from './refusals.ts';

// What a chat that Puffin runs by itself can read. It works on texts of others, and what it reads
// could end in a commit or an answer that nobody saw before. So everything of the user is closed, and
// what is open is named here: nobody can list all the places where programs keep keys.

/** At the top of the disk, what belongs to the system and to programs. Everything else there is closed. */
const OF_SYSTEM = new Set(['.file', '.nofollow', '.resolve', '.vol', 'Applications', 'Library', 'System', 'bin', 'boot', 'cores', 'dev', 'etc', 'lib', 'lib64', 'nix', 'opt', 'private', 'proc', 'run', 'sbin', 'sys', 'usr', 'var']);
/** The same for a sandbox in which everything is closed that nobody names. */
export const systemPlaces = () => ['/Applications', '/Library', '/System', '/bin', '/dev', '/nix', '/opt', '/private/etc', '/private/var/db', '/private/var/select', '/sbin', '/usr'].filter((path) => existsSync(path));
/** In those, where data of the user can be. */
const OF_USER = ['/Users', '/Volumes', '/private/tmp', '/private/var/tmp', '/private/var/folders', '/opt/homebrew/var', '/usr/local/var'];

/**
 * In the home folder: versions of languages, and packages that were downloaded. Only to read. Not the
 * folders around them, because those hold keys too, such as `.cargo/credentials.toml`.
 */
const TOOLS = [
  '.volta', '.nvm', '.fnm', '.local/share/fnm', '.nodenv', '.bun/bin', '.bun/install/cache', '.deno/bin', 'Library/Caches/deno', '.yarn/berry/cache', '.asdf/installs', '.asdf/shims', '.local/share/mise/installs', '.local/share/mise/shims',
  '.pyenv', '.local/share/uv/python', '.rbenv', '.rvm/rubies', '.rvm/gems', '.rvm/bin', '.rvm/scripts', '.rustup', '.cargo/bin', '.cargo/registry', '.cargo/git', 'go/bin', 'go/pkg/mod', '.sdkman/candidates', '.m2/repository', '.m2/wrapper', '.gradle/wrapper',
  '.dotnet/sdk', '.dotnet/shared', '.dotnet/host', '.dotnet/packs', '.dotnet/dotnet', '.dotnet/sdk-manifests', '.dotnet/templates', '.nuget/packages', '.pub-cache/hosted',
  '.cache/ms-playwright', '.cache/puppeteer', 'Library/Caches/ms-playwright', 'Library/Caches/Cypress',
];

type Env = Record<string, string | undefined>;
export interface Sight {
  closed: string[];
  /** Within what is closed. Only to read. */
  open: string[];
}

/** What programs may see that Puffin starts by itself, beside their copy. With `opened`, what the user added for it. */
export function sightOf(env: Env, opened: string[] = [], home = realPath(homedir())): Sight {
  const closed = [...new Set([home, ...OF_USER, realPath(tmpdir()), ...readdirSync('/').filter((name) => !OF_SYSTEM.has(name)).map((name) => realPath(`/${name}`)).filter((path) => existsSync(path))])];
  const isClosed = (path: string) => closed.some((one) => isInside(one, path));
  const paths = (env.PATH ?? '').split(delimiter).filter((one) => isAbsolute(one) && existsSync(one)).map(realPath);
  // A folder on the path can hold everything, such as the home folder itself.
  const programs = paths.filter((one) => isClosed(one) && !closed.some((place) => isInside(one, place)));
  const tools = TOOLS.map((path) => realPath(join(home, path))).filter((path) => existsSync(path));
  const found = [...new Set([...tools, ...programs, ...opened.filter((one) => isAbsolute(one)).map(realPath)])];
  return { closed, open: found.filter((one) => !found.some((other) => other !== one && isInside(other, one))) };
}

/** Why the user cannot open this for an agent that works by itself. */
export function cannotOpen(path: string, hidden: string[], home = realPath(homedir())): string | null {
  if (!isAbsolute(path) || !existsSync(path)) return 'It is not there.';
  const real = realPath(path);
  if ([home, ...OF_USER].some((one) => isInside(real, one))) return 'It holds everything you have. Choose a folder in it.';
  if (KEY_PLACES.some((one) => isInside(realPath(one), real) || isInside(real, realPath(one)))) return 'Your keys are in it.';
  if (hidden.some((one) => isInside(realPath(one), real) || isInside(real, realPath(one)))) return 'It is Puffin’s own data.';
  return null;
}

/** A home and a temporary folder that programs have for themselves: many stop when they cannot read the settings in theirs. */
export interface Room {
  folder: string;
  home: string;
  /** What is different for programs in it. An empty text is a variable that they do not get. */
  env: Record<string, string>;
  remove(): Promise<void>;
}

export interface Alone {
  sight: Sight;
  room: Room;
}

/** Does this with a room, and takes it away after. */
export async function inRoom<T>(env: Env, opened: string[] | undefined, work: (alone: Alone) => Promise<T>): Promise<T> {
  const sight = sightOf(env, opened);
  const room = await makeRoom(env, sight);
  try {
    return await work({ sight, room });
  } finally {
    await room.remove();
  }
}

export async function makeRoom(env: Env, { open }: Sight, home = realPath(homedir())): Promise<Room> {
  const folder = await mkdtemp(join(realPath(tmpdir()), 'puffin-run-'));
  const room = { folder, home: join(folder, 'home'), remove: () => rm(folder, { recursive: true, force: true }) };
  await mkdir(room.home);
  await mkdir(join(folder, 'tmp'));
  for (const path of open) {
    if (!isInside(home, path)) continue;
    const place = join(room.home, relative(home, path));
    await mkdir(dirname(place), { recursive: true });
    await symlink(path, place);
  }
  const changed: Record<string, string> = Object.fromEntries(secretNames(env).map((name) => [name, '']));
  for (const [name, value] of Object.entries(env)) {
    if (!value || name in changed || !isAbsolute(value) || value.includes(delimiter)) continue;
    const real = realPath(value);
    if (isInside(home, real) && !open.some((one) => isInside(one, real))) changed[name] = join(room.home, relative(home, real));
  }
  // Watching files goes through a service that also tells what changes elsewhere, so it is closed.
  // Without its own variable, the `node` of Volta starts itself again and again in another home.
  const volta = !env.VOLTA_HOME && existsSync(join(room.home, '.volta')) && { VOLTA_HOME: join(home, '.volta') };
  return { ...room, env: { ...changed, ...developerTools(env), ...volta, HOME: room.home, TMPDIR: join(folder, 'tmp'), CHOKIDAR_USEPOLLING: '1' } };
}

/**
 * On macOS `git`, `python3` and `clang` in /usr/bin only look for the real ones, with a cache outside the
 * room, and complain on each call that they cannot write it. So the real ones come before them.
 */
function developerTools(env: Env): Record<string, string> {
  const root = realPath('/var/db/xcode_select_link');
  const there = (...names: string[]) => names.map((name) => join(root, name)).filter((path) => existsSync(path));
  const folders = there('Toolchains/XcodeDefault.xctoolchain/usr/bin', 'usr/bin');
  const [sdk] = there('Platforms/MacOSX.platform/Developer/SDKs/MacOSX.sdk', 'SDKs/MacOSX.sdk');
  if (!folders.length) return {};
  const all = (env.PATH ?? '').split(delimiter);
  const at = all.indexOf('/usr/bin');
  return at < 0 ? {} : { PATH: [...all.slice(0, at), ...folders, ...all.slice(at)].join(delimiter), ...(sdk && !env.SDKROOT && { SDKROOT: sdk }) };
}

export interface Wanted {
  /** Places, and ports such as `localhost:5432`. */
  places: string[];
  /** For the user: what was refused, what is only said, and which program listens on a port. */
  about: string;
}

/**
 * What was closed and this output asks for, for the user to open: places, and ports of other programs. It
 * is text of others, so nothing follows from it by itself, and what the sandbox did not refuse is not in
 * it. Null for `refused` when nobody knows that; then `about` tells that only the tests say so.
 */
export function wantedIn(output: string, refused: Refused | null, { closed, open }: Sight, room: Pick<Room, 'folder' | 'home'>, openPorts: number[], taken: Map<number, Listener>, hidden: string[], home = realPath(homedir())): Wanted | undefined {
  const tried = refused && new Set([...refused.places].map((path) => realPath(path)));
  const proven = new Set<string>();
  const said = new Set<string>();
  for (const line of output.split('\n')) {
    const isRefused = /not permitted|EPERM|EACCES|permission denied/i.test(line);
    if (!isRefused && !/no such file|ENOENT/i.test(line)) continue;
    for (const [, text] of isRefused ? line.matchAll(/(?:127\.0\.0\.1:|localhost:|::1\]?:|\bport )(\d{1,5})\b/g) : []) {
      const port = Number(text);
      if (openPorts.includes(port) || cannotOpenPort(port, taken) !== null || refused?.ports.has(port) === false) continue;
      (refused ? proven : said).add(`localhost:${port}`);
    }
    for (const [, quoted, bare] of line.matchAll(/['"`](\/[^'"`]+)['"`]|(?<![\w.:/])(\/[^\s'"`:,;()]+)/g)) {
      const named = realPath((quoted ?? bare)!);
      const isOfHome = isInside(room.home, named);
      if (!isRefused && !isOfHome) continue; // Then it is not there for the user either.
      const path = isOfHome ? join(home, relative(room.home, named)) : named;
      if (open.some((one) => isInside(one, path)) || !closed.some((one) => isInside(one, path)) || isInside(room.folder, path) || cannotOpen(path, hidden, home) !== null) continue;
      // In a home of its own there is nothing to refuse, so the log says nothing of it.
      if (tried?.has(path)) proven.add(path);
      else if (!tried || isOfHome) said.add(path);
    }
  }
  const places = [...proven, ...[...said].filter((one) => !proven.has(one))].slice(0, MOST_WANTED);
  if (!places.length) return undefined;
  const listed = (from: Set<string>) => places.filter((one) => from.has(one)).join(', ');
  const unsure = new Set(places.filter((one) => !proven.has(one)));
  const about = [
    listed(proven) && `The sandbox refused them ${listed(proven)}.`,
    listed(unsure) && `The tests say that they need ${listed(unsure)}. Puffin cannot tell whether that is so.`,
    ...places.flatMap((one) => {
      const port = portOf(one);
      if (port === null) return [];
      const program = taken.get(port)?.program;
      return [program ? `On ${one} listens ${program}.` : `Puffin sees no program of yours that listens on ${one}.`];
    }),
  ];
  return { places, about: about.filter(Boolean).join(' ') };
}
const MOST_WANTED = 10;

const SECRET = /TOKEN|SECRET|PASSW|CREDENTIAL|PRIVATE|(^|_)(API|ACCESS|AUTH|SIGNING|ENCRYPTION)?_?KEY(_|$)|(^|_)PAT$|^SSH_AUTH_SOCK$|COOKIE|_DSN$|CONNECTION_STRING|DATABASE_URL/i;
/** The variables that can hold a key or password. */
export const secretNames = (env: Env) => Object.keys(env).filter((name) => SECRET.test(name));
