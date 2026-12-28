import { visible, type ChangedRepository, type Chat, type Repository, type ResultItem } from '../../protocol/index.ts';
import { listed, plural } from '../lib/text.ts';

// What the user should know before Accept, in words. A note that is the same for all repositories is
// said once, and only what differs stands with its repository.

export interface Notes {
  /** By the id of the repository. */
  own: Map<string, string[]>;
  common: string[];
  /** The repository whose settings can help, if there is one. */
  settingsOf: string | null;
}

const find = <T extends { repositoryId: string }>(list: T[], id: string) => list.find(({ repositoryId }) => repositoryId === id);

/** Those of which no tests ran, because there is no command for them. */
export const withoutTests = ({ repositories }: Pick<ResultItem, 'repositories'>, all: Repository[]) =>
  repositories.flatMap(({ repositoryId, tests }) => (tests ? [] : all.filter(({ id, test }) => id === repositoryId && !test)));

/** What the copy still lacks, as far as the settings do not take care of it by now. */
function missingIn(chat: Chat, { id, copies, setup }: Repository): string[] {
  const missing = find(chat.repositories, id)?.worktree?.missing ?? [];
  // A setup command is there to make folders such as node_modules.
  return missing.filter((path) => !copies.includes(path.replace(/\/$/, '')) && !(setup && path.endsWith('/')));
}

/** `saysNoTests`: this is the card that says, once for the project, that there is no test command. */
export function notesOn(result: Pick<ResultItem, 'repositories'>, chat: Chat, all: Repository[], saysNoTests: boolean): Notes {
  let settingsOf: string | null = null;
  const untested = saysNoTests ? withoutTests(result, all) : [];

  const notesOf = ({ repositoryId, tests, gaps, skippedHooks, notes = [] }: ChangedRepository): string[] => {
    const repository = all.find(({ id }) => id === repositoryId);
    const missing = repository && (tests?.state === 'failed' || untested.includes(repository)) ? missingIn(chat, repository) : [];
    const needsTests = skippedHooks.length > 0 && !repository?.test;
    if (missing.length || needsTests) settingsOf ??= repositoryId;
    return [
      ...(gaps.includes('submodules') ? ['Accept leaves out changes inside submodules.'] : []),
      ...(gaps.includes('changing-files') ? ['Accept may leave out files that kept changing at the end of the work.'] : []),
      ...notes,
      ...(skippedHooks.length ? [`Accept does not run your ${listed(skippedHooks)} ${skippedHooks.length === 1 ? 'hook' : 'hooks'}.${needsTests ? ' A test command can do that check.' : ''}`] : []),
      ...(missing.length ? [`${tests ? 'The tests ran' : 'The agent worked'} without ${listed(missing.map(visible))}, because git leaves ${missing.length === 1 ? 'it' : 'them'} out of a copy.`] : []),
    ];
  };
  const own = new Map(result.repositories.map((one) => [one.repositoryId, notesOf(one)]));
  const [first = [], ...others] = own.values();
  const shared = first.filter((note) => others.every((notes) => notes.includes(note)));
  for (const [id, notes] of own) own.set(id, notes.filter((note) => !shared.includes(note)));

  const isOne = chat.repositories.length === 1;
  const common = [...shared];
  if (untested.length) {
    settingsOf = untested[0]!.id;
    common.unshift(isOne ? 'Puffin ran no tests, because this project has no test command.' : `Puffin ran no tests in ${listed(untested.map(({ name }) => name))}, because there is no test command.`);
  }
  const uncommitted = result.repositories.flatMap(({ repositoryId }) => {
    const count = find(chat.repositories, repositoryId)?.worktree?.uncommitted ?? 0;
    return count ? [{ count, name: all.find(({ id }) => id === repositoryId)?.name ?? '' }] : [];
  });
  if (uncommitted.length) {
    common.unshift(
      isOne
        ? `The agent worked without your ${uncommitted[0]!.count === 1 ? 'uncommitted change' : plural(uncommitted[0]!.count, 'uncommitted change')}.`
        : `The agent worked without your uncommitted changes: ${listed(uncommitted.map(({ count, name }) => `${count} in ${name}`))}.`,
    );
  }
  return { own, common, settingsOf };
}
