import type { WindowPlugin } from '../../../plugin-api/index.ts';
import type { GitState } from '../../../plugins/git/contract.ts';
import { engineState } from '../../client.ts';
import { drawNow } from '../../lib/focus.ts';
import { showSide, showSnack } from '../../shell/state.ts';
import { whereNow } from '../where.ts';
import { DiffTab } from './DiffTab.tsx';
import { GitList } from './GitList.tsx';
import { askPush, branchesOf, focusMessage, lookForNew, pull, stateSoon, states, switchTo } from './repository.ts';

const repositoriesNow = () => whereNow().project?.repositories.map(({ repositoryId }) => repositoryId) ?? [];

/** Shows the list, and does it in the only repository where it makes sense. With more of them the user picks one there. */
async function inOne(makesSense: (state: GitState) => boolean, run: (repositoryId: string) => unknown, texts: { none: string; more: string }) {
  showSide('git.git');
  drawNow();
  const all = repositoriesNow();
  if (all.length === 1) return void run(all[0]!); // What cannot be done is said in the list.
  const found = (await Promise.all(all.map(async (id) => ({ id, state: await stateSoon(id) })))).filter(({ state }) => state && makesSense(state));
  if (found.length === 1) run(found[0]!.id);
  else showSnack(found.length ? texts.more : texts.none);
}

export const gitWindow: WindowPlugin = {
  id: 'git',
  sidebars: { git: GitList },
  tabs: {
    diff: {
      title: (about) => {
        const { repositories } = engineState();
        const name = repositories.length > 1 && repositories.find(({ id }) => id === about)?.name;
        return name ? `Your changes: ${name}` : 'Your changes';
      },
      exists: (about) => engineState().repositories.some(({ id }) => id === about),
      View: DiffTab,
    },
  },
  commands: () => {
    const cannot = repositoriesNow().length ? null : 'Open a folder first.';
    return {
      commit: { cannot, run: () => void inOne(({ files }) => files.length > 0, focusMessage, { none: 'There is nothing to commit.', more: 'Choose where to commit.' }) },
      push: { cannot, run: () => void inOne(({ unpushed }) => unpushed.length > 0, askPush, { none: 'There is nothing to push.', more: 'Choose which one to push.' }) },
      pull: { cannot, run: () => void inOne(({ upstream }) => upstream !== null, pull, { none: 'There is nothing to pull.', more: 'Choose which one to pull.' }) },
      fetch: {
        cannot,
        run: () => {
          showSide('git.git');
          for (const id of repositoriesNow()) void lookForNew(id);
        },
      },
    };
  },
  /** The branches, so that one of hundreds is a few letters away. */
  async find(text) {
    const words = text.toLowerCase();
    const all = await Promise.all(repositoriesNow().map(async (id) => ({ id, branches: await branchesOf(id).catch(() => []) })));
    return all.flatMap(({ id, branches }) =>
      branches
        .filter(({ name }) => name.toLowerCase().includes(words) && name !== states.seen({ repositoryId: id }).value?.branch)
        .slice(0, 5)
        .map(({ name }) => ({
          id: `branch ${id} ${name}`,
          title: `Switch to ${name}`,
          sub: all.length > 1 ? engineState().repositories.find((one) => one.id === id)?.name ?? '' : '',
          icon: 'call_split',
          kind: 'Branch',
          run: () => {
            showSide('git.git');
            void switchTo(id, name);
          },
        })),
    );
  },
};
