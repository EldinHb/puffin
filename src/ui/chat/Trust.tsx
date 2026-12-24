import { useState } from 'react';
import { PRODUCT, toProblem, type Brought, type Problem, type Repository } from '../../protocol/index.ts';
import { request } from '../client.ts';
import { FixedIcon } from '../components/Icon.tsx';
import { Entering } from './Entering.tsx';
import { Exact, ReadAll } from './Exact.tsx';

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
export function Trust({ repository, onChooseOther, onDone }: { repository: Repository; onChooseOther: (() => void) | undefined; onDone: () => void }) {
  const [problem, setProblem] = useState<Problem | null>(null);
  const { id, folder, brings } = repository;
  const ignored = brings.filter(({ kind }) => kind === 'ignored-setting');
  const active = brings.filter(({ kind }) => kind !== 'ignored-setting');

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
      {active.length > 0 ? (
        <>
          <p className="why">The agent will read, change and run things here. The folder also brings these along, and they can run by themselves:</p>
          <Brings label="What the folder brings" items={active} />
        </>
      ) : (
        <p className="why">The agent will read, change and run things here.</p>
      )}
      {ignored.length > 0 && (
        <>
          <p className="why">{PRODUCT} never uses these settings of the folder, also not after you trust it. They can send your chat elsewhere or start programs, so only your own settings may decide this:</p>
          <Brings label="Settings that are not used" items={ignored} />
        </>
      )}
      {problem && (
        <p className="more" role="alert">
          {problem.message} {problem.fix}
        </p>
      )}
      <div className="answers">
        {onChooseOther && (
          <button type="button" onClick={onChooseOther}>
            Choose another folder
          </button>
        )}
        <button type="button" className="yes" onClick={() => void trust()}>
          Trust this folder
        </button>
      </div>
    </Entering>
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
