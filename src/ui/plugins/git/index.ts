import type { TabType, WindowPlugin } from '../../../plugin-api/index.ts';
import type { GitState } from '../../../plugins/git/contract.ts';
import { visible } from '../../../protocol/index.ts';
import { engineState } from '../../client.ts';
import { drawNow, focusInside } from '../../lib/focus.ts';
import { say, showSide, showSnack } from '../../shell/state.ts';
import { quoted } from '../../lib/theirs.ts';
import { whereNow } from '../where.ts';
import { allPulls, openAllPulls, pause } from './all-pulls.ts';
import { AllPulls } from './AllPulls.tsx';
import { DiffTab } from './DiffTab.tsx';
import { GitList } from './GitList.tsx';
import { known, linkIn, nameOf, openSource, read } from './github.ts';
import { DraftTab, isProposalThere, ReviewTab, titleOfDraft, titleOfReview } from './ProposalTabs.tsx';
import { SourceTab } from './SourceTab.tsx';
import { RulesTab } from './RulesTab.tsx';
import { askPush, branchesOf, focusMessage, link, lookForNew, pull, stateSoon, states, switchTo } from './repository.ts';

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

async function pauseAll(isPaused: boolean) {
  if (await pause(isPaused)) say(isPaused ? 'Pull requests are paused' : 'Pull requests go on');
  else focusInside(openAllPulls().id);
}

/** By address, and named by its number once it was read: the title is of someone else. Each kind of tab needs an object of its own. */
const sourceTab = (): TabType => ({
  title: (url) => (known.get()[url] ? nameOf(known.get()[url]!) : 'From GitHub'),
  exists: (url) => linkIn(url) !== null,
  subscribe: known.subscribe,
  View: SourceTab,
});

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
    pulls: { title: () => 'Pull requests', exists: (about) => about === 'all', View: AllPulls },
    trial: { title: () => 'What Puffin may approve', exists: (about) => engineState().repositories.some(({ id }) => id === about), View: RulesTab },
    issue: sourceTab(),
    'pull-request': sourceTab(),
    draft: { title: titleOfDraft, exists: isProposalThere, View: DraftTab },
    review: { title: titleOfReview, exists: isProposalThere, View: ReviewTab },
  },
  commands: () => {
    const cannot = repositoriesNow().length ? null : 'Open a folder first.';
    const all = allPulls.seen({}).value;
    const isPaused = all?.isPaused;
    const notOn = all && !all.places.some(({ settings }) => settings.isOn) ? 'Agents do not work on pull requests yet.' : null;
    return {
      pulls: { cannot, run: () => focusInside(openAllPulls().id) },
      // The list says what went wrong, and what the pause means.
      'pause-pulls': { cannot: cannot ?? notOn ?? (isPaused ? 'They are paused already.' : null), run: () => void pauseAll(true) },
      'resume-pulls': { cannot: cannot ?? notOn ?? (isPaused === false ? 'They are not paused.' : null), run: () => void pauseAll(false) },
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
  /** The repository is in the id, and choosing the trial again takes the row away. */
  waitAnswers: ({ id, group }) => (group === 'went-back' ? [{ text: 'Stay with the trial', says: 'Left at the trial', run: () => link.call('setPulls', { repositoryId: id.slice('back:'.length), approve: 'try' }) }] : []),
  /** The branches, so that one of hundreds is a few letters away, and what a link is of. */
  async find(text) {
    const address = linkIn(text);
    if (address) {
      const { source } = await read(address);
      return [{ id: `source ${source.url}`, title: quoted(source.title), sub: source.repository, icon: source.kind === 'issue' ? 'adjust' : 'merge', kind: nameOf(source), isExact: true, run: () => focusInside(openSource(source).id) }];
    }
    const words = text.toLowerCase();
    const all = await Promise.all(repositoriesNow().map(async (id) => ({ id, branches: await branchesOf(id).catch(() => []) })));
    return all.flatMap(({ id, branches }) =>
      branches
        .filter(({ name }) => name.toLowerCase().includes(words) && name !== states.seen({ repositoryId: id }).value?.branch)
        .slice(0, 5)
        .map(({ name }) => ({
          id: `branch ${id} ${name}`,
          title: `Switch to ${visible(name)}`,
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
