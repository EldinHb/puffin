import { ANSWER_LATER, Waits } from '../components/Waits.tsx';
import { PRODUCT, toProblem, type Brought, type Repository } from '../../protocol/index.ts';
import { request } from '../client.ts';
import { FixedIcon } from '../components/Icon.tsx';
import { Entering } from './Entering.tsx';
import { Exact, ReadAll } from './Exact.tsx';
import { useProblem } from '../lib/problems.ts';

const KINDS: Record<Brought['kind'], string> = {
  'mcp-server': 'Starts with the agent, and gives it tools',
  'allow-rule': 'Lets the agent do this without a question',
  'claude-settings': 'Settings for Claude Code, which can start commands',
  'codex-settings': 'Settings for Codex, which can start commands',
  'antigravity-settings': 'Settings for Antigravity, which can start commands',
  'git-hook': 'Runs when git does something',
  'git-filter': 'Runs when git reads or writes a file',
  'git-fsmonitor': 'Tells git which files changed',
  'git-program': 'A program that git starts',
  'ignored-setting': 'Never used, also not after you trust the folder',
};

/** Asked once per folder, before anything runs in it. What you typed stays in the box meanwhile. */
export function Trust({ repository, other, onDone }: { repository: Repository; /** The way out, where there is one. */ other: { name: string; run: () => void } | undefined; onDone: () => void }) {
  const [problem, setProblem] = useProblem();
  const { id, folder, brings } = repository;

  const trust = async () => {
    try {
      await request('trustRepository', { repositoryId: id, brings });
      onDone();
    } catch (error) {
      setProblem(toProblem(error));
    }
  };

  return (
    <Entering as="section" kind="grow" className="approval trust" id={`trust-${id}`} label="Do you trust this folder?">
      <p className="by">
        <FixedIcon name="shield" /> {PRODUCT} asks this once, and again when the settings for agents in the folder change
      </p>
      <h3>Do you trust this folder?</h3>
      <p>
        <code>
          <Exact text={folder} />
        </code>
      </p>
      <WhatItBrings repository={repository} />
      {problem && (
        <p className="more" role="alert">
          {problem.message} {problem.fix}
        </p>
      )}
      <Waits className="answers" note={ANSWER_LATER}>
        {other && (
          <button type="button" onClick={other.run}>
            {other.name}
          </button>
        )}
        <button type="button" className="yes" onClick={() => void trust()}>
          Trust this folder
        </button>
      </Waits>
    </Entering>
  );
}

/** What a yes to a folder means: all that comes along with it. */
export function WhatItBrings({ repository: { brings }, isAsked = false }: { repository: Repository; /** In a question that says what the agent may do. */ isAsked?: boolean }) {
  const works = isAsked ? 'This folder is new to Puffin. A yes also means that you trust it.' : 'The agent will read, change and run things here.';
  const ignored = brings.filter(({ kind }) => kind === 'ignored-setting');
  const active = brings.filter(({ kind }) => kind !== 'ignored-setting');
  return (
    <>
      {active.length > 0 ? (
        <>
          <p className="why">{works} The folder also brings these along, and they can run by themselves:</p>
          <Brings label="What the folder brings" items={active} />
        </>
      ) : (
        <p className="why">{works}</p>
      )}
      {ignored.length > 0 && (
        <>
          <p className="why">{PRODUCT} never uses these settings of the folder, also not after you trust it. They can send your chat elsewhere or start programs, so only your own settings may decide this:</p>
          <Brings label="Settings that are not used" items={ignored} />
        </>
      )}
    </>
  );
}

function Brings({ label, items }: { label: string; items: Brought[] }) {
  return (
    <ReadAll label={label}>
      <ul>
        {items.map(({ kind, name, version }) => (
          <li key={`${kind} ${name} ${version}`}>
            <code>
              <Exact text={name} />
            </code>
            <span>{KINDS[kind]}</span>
          </li>
        ))}
      </ul>
    </ReadAll>
  );
}
