import type { Host } from '../../plugin-api/index.ts';
import { KEYS, ProblemError, withoutKeys } from '../../protocol/index.ts';

// What Puffin does not send by itself. An agent that worked on the texts of others can have been talked
// into anything, and nobody sees this before it is there. So it rather stops once too often.

/** In characters. More than this nobody can have asked for in a comment. */
const LARGEST = 2_000_000;
/** A shorter value is in ordinary text too. */
const SHORTEST_SECRET = 8;

const PLACES: [RegExp, string][] = [
  [/(^|\/)\.(github|gitlab|circleci|buildkite|azuredevops|forgejo|gitea)(\/|$)|(^|\/)(\.gitlab-ci|\.travis|azure-pipelines|bitbucket-pipelines|appveyor|\.drone|action|renovate)[^/]*\.(ya?ml|json)$|(^|\/)Jenkinsfile/i, 'the automatic checks of the project'],
  [/(^|\/)(\.husky|\.githooks|\.git-hooks|\.hooks|hooks)(\/|$)|(^|\/)(\.?lefthook|\.pre-commit)[^/]*$/i, 'a hook that starts by itself'],
  [/(^|\/)(CLAUDE|AGENTS|GEMINI|AGENTS\.override|CLAUDE\.local|copilot-instructions)\.md$|(^|\/)\.(claude|codex|agents|gemini|cursor|windsurf|cline|continue)(\/|$)|(^|\/)\.(cursorrules|windsurfrules|mcp\.json)$/i, 'what agents are told or start with'],
  [/(^|\/)\.(vscode|idea|devcontainer|zed)(\/|$)|(^|\/)\.devcontainer\.json$|\.code-workspace$/i, 'settings of an editor, which can start programs'],
  [/(^|\/)(\.env|\.envrc|\.npmrc|\.yarnrc|\.pypirc|\.netrc|\.pnpmfile|\.gitattributes|\.gitignore|\.gitmodules|\.gitconfig|\.lfsconfig|\.tool-versions|\.mise|mise\.toml|CODEOWNERS)[^/]*$/i, 'a setting that can hold a key, start something or decide who has to agree'],
  [/\.(pem|key|p12|pfx|jks|keystore|kdbx|ppk|asc|gpg)$|(^|\/)id_(rsa|dsa|ecdsa|ed25519)[^/]*$|(^|\/)(credentials|secrets?)(\.[^/]*)?$/i, 'a file for keys'],
];

/** Something that starts by itself, or that decides what agents and programs do: what it is. */
export const startsWhat = (path: string) => PLACES.find(([place]) => place.test(path))?.[1];
export const startsSomething = (path: string) => startsWhat(path) !== undefined;

/** Scripts that run when somebody only installs. */
const BY_ITSELF = /^[+-]\s*"(pre|post)?(install|prepare|publish|pack|prepublishOnly|dependencies)"\s*:/;
const SECRET_NAME = /TOKEN|SECRET|PASSW|CREDENTIAL|PRIVATE|KEY|COOKIE|_DSN|CONNECTION_STRING|DATABASE_URL|(^|_)PAT$/i;

const LIKE_A_KEY = 'something that looks like a key or a password';

/** Null when nothing is wrong with these words, or else what is, for the user. */
export const keyIn = (text: string, env: Record<string, string | undefined>): string | null => (withoutKeys(text) !== text ? LIKE_A_KEY : keyInCode(text, env));

/** What the user sends themselves: they are asked once whether it is meant. */
export async function askAboutKeys(host: Host, texts: string[], isMeant = false) {
  if (isMeant) return;
  const env = await host.env();
  const found = texts.map((text) => keyIn(text, env)).find((one) => one !== null);
  if (found) throw new ProblemError('has-key', `There is ${found} in it. Nothing was sent.`, 'Take it out, or send it as it is when that is what you mean.');
}

/** Code gives things a name like "token" all the time, so there only the shape of a key counts. */
export function keyInCode(text: string, env: Record<string, string | undefined>): string | null {
  const plain = text.replace(/\s+/g, '');
  if (KEYS.some((one) => one.test(text))) return LIKE_A_KEY;
  const found = Object.entries(env).find(([name, value]) => value && value.length >= SHORTEST_SECRET && SECRET_NAME.test(name) && !/^[/~]|^\d+$|^(true|false)$/i.test(value) && [value, Buffer.from(value).toString('base64').replace(/=+$/, '')].some((one) => plain.includes(one.replace(/\s+/g, ''))));
  return found ? `the value of ${found[0]} on your computer` : null;
}

/** The same for what changed between two commits. */
export async function sensitiveIn(host: Host, top: string, before: string, after: string, env: Record<string, string | undefined>): Promise<string | null> {
  const raw = (await host.git(top, ['diff-tree', '-r', '-z', '--no-renames', before, after])).split('\0');
  const paths: string[] = [];
  for (let at = 0; at + 1 < raw.length; at += 2) {
    const [, from, to] = /^:(\d+) (\d+) /.exec(raw[at]!) ?? [];
    const path = raw[at + 1]!;
    paths.push(path);
    if ([from, to].includes('160000')) return `${path}, which leads to another repository`;
    if ([from, to].includes('120000')) return `${path}, a link to another file`;
  }
  for (const path of paths) {
    const why = startsWhat(path);
    if (why) return `${path}: ${why}`;
  }
  // As text also what a setting of the repository calls something else.
  const diff = await host.git(top, ['diff-tree', '-r', '-p', '--text', '--no-renames', '--no-ext-diff', '--no-textconv', '--unified=0', before, after]);
  if (diff.length > LARGEST) return 'more changes than somebody can have asked for in a comment';
  let path = '';
  let isHeader = true;
  const added: string[] = [];
  for (const line of diff.split('\n')) {
    // A line of a file never begins like one of these two.
    if (line.startsWith('diff --git ')) [path, isHeader] = [line, true];
    else if (line.startsWith('@@ ')) isHeader = false;
    else if (isHeader) continue;
    else if (/^[+-]/.test(line) && /\/(package|composer|deno)\.jsonc?"?$/.test(path) && BY_ITSELF.test(line)) return `${line.slice(1).trim().slice(0, 100)}: a script that runs by itself when somebody installs the project`;
    else if (line.startsWith('+')) added.push(line.slice(1));
  }
  return keyInCode(added.join('\n'), env);
}
