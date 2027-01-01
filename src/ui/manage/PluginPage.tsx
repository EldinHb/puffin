import { useRef, useState } from 'react';
import { addsOf, rightsOf, SCREEN_NAMES, toProblem, type Outside, type Plugin, type PluginProposal } from '../../protocol/index.ts';
import { Notice } from '../chat/Notice.tsx';
import { request, useEngine } from '../client.ts';
import { Icon } from '../components/Icon.tsx';
import { Switch } from '../components/Switch.tsx';
import { Words } from '../components/Words.tsx';
import { focusInside } from '../lib/focus.ts';
import { useProblem } from '../lib/problems.ts';
import { useStore } from '../lib/store.ts';
import { day, listed, plural } from '../lib/text.ts';
import { openTab, type Tab } from '../panes/workspace.ts';
import { giveScreen, standIns, takeBack } from '../plugins/outside/stand-ins.ts';
import { pageOf } from '../settings/pages.ts';
import { useCopy } from '../shell/copy.ts';
import { canChange, changePlugin, madeIn, placesOf } from '../studio/studio.ts';
import { Confirm } from '../shell/Confirm.tsx';
import { say } from '../shell/state.ts';
import { AccountOf } from './AccountOf.tsx';
import { AddPlugin } from './AddPlugin.tsx';
import { AddsList } from './AddsList.tsx';
import { AsksAgent } from './AsksAgent.tsx';
import { Found } from './Found.tsx';
import { KeyOf } from './KeyOf.tsx';
import { ADD, iconOf, turn } from './manage.ts';
import { ToolChoices } from './ToolChoices.tsx';
import { lookAgain, Repair, sayTaken } from './Repair.tsx';
import { theMac } from '../lib/here.ts';
import { isDrawnHere } from '../plugins/registry.ts';
import { OnlyThere } from './OnlyThere.tsx';

export function PluginPage({ tab }: { tab: Tab }) {
  const plugin = useEngine((state) => state.plugins.find(({ id }) => id === tab.about));
  return (
    <div className="scroll" tabIndex={0} role="region" aria-label="Plugin">
      <div className="col page plugin">{tab.about === ADD ? <AddPlugin tabId={tab.id} /> : plugin && <About plugin={plugin} />}</div>
    </div>
  );
}

function About({ plugin }: { plugin: Plugin }) {
  const { manifest, isOn, running, outside } = plugin;
  const [isAsked, setAsked] = useState(false);
  const cancel = useRef<HTMLButtonElement>(null);
  const isRemoved = outside?.removed != null;
  const isMade = useEngine((state) => madeIn(plugin, state) !== undefined);
  const places = outside && isOn && !isRemoved && !outside.problem && isDrawnHere(plugin) ? placesOf(manifest) : [];
  const adds = outside ? addsOf(manifest, null).filter(({ kind }) => kind !== 'name') : [];
  return (
    <>
      <div className="pagehead">
        <span className="tile">
          <Icon name={iconOf(manifest)} />
        </span>
        <h2>{manifest.name}</h2>
        {!isRemoved && !outside?.problem && <Switch isOn={isOn} label={manifest.name} onChange={(next) => (!next && running.length ? setAsked(true) : void turn(plugin, next))} />}
      </div>
      <p>{outside ? manifest.description : <Words text={manifest.description} />}</p>
      {!isDrawnHere(plugin) && !isRemoved && <OnlyThere>You added this plugin. Your agents use it from here too. Its own tabs and panels only show on {theMac()}.</OnlyThere>}
      {!isRemoved && !outside?.problem && <p className="dim">{isOn ? 'Turn it off and it disappears from the window. What it kept is there again when you turn it on.' : 'Off. It leaves nothing on the screen and runs nothing.'}</p>}
      {outside?.problem && !isRemoved && (
        <>
          <Notice problem={outside.problem} />
          {/repair it/i.test(outside.problem.fix ?? '') && <Repair id={plugin.id} name={manifest.name} outside={outside} />}
        </>
      )}
      {outside?.stopped && !outside.problem && !isRemoved && <Notice problem={outside.stopped} />}
      {outside && isOn && !isRemoved && manifest.settings.length > 0 && (
        <button type="button" className="tonal own" onClick={() => focusInside(openTab('settings', pageOf(plugin.id)).id)}>
          Settings of {manifest.name}
        </button>
      )}
      {(manifest.theme || manifest.layout) && isOn && isDrawnHere(plugin) && (
        <button type="button" className="tonal own" onClick={() => openTab('settings', 'look')}>
          Choose it in Appearance
        </button>
      )}
      {canChange(plugin) && (
        <button type="button" className="tonal own" onClick={() => changePlugin(plugin)}>
          <Icon name="edit" />
          {isMade ? 'Change it' : 'Make my own version'}
        </button>
      )}
      {places.length > 0 && (
        <>
          <h3>Where you find it</h3>
          <ul className="where">
            {places.map((one) => (
              <li key={one}>{one}</li>
            ))}
          </ul>
        </>
      )}
      {adds.length > 0 && (
        <>
          <h3>What it adds</h3>
          <AddsList adds={adds} />
        </>
      )}
      {outside && isOn && !outside.problem && !isRemoved && isDrawnHere(plugin) && <InPlaceOf plugin={plugin} />}
      {outside && !outside.problem && !isRemoved && manifest.keys.map((one) => <KeyOf key={one.id} plugin={plugin} wanted={one} />)}
      {outside && !outside.problem && !isRemoved && manifest.accounts.map((one) => <AccountOf key={one.id} plugin={plugin} account={one} />)}
      {outside && !outside.problem && !isRemoved && <ToolChoices plugin={plugin} />}
      {outside && !outside.problem && !isRemoved && <AsksAgent plugin={plugin} />}
      {outside ? <FromOutside plugin={plugin} outside={outside} isMade={isMade} /> : <p className="dim">Comes with Puffin.</p>}
      {isAsked && (
        <Confirm
          title={`Turn off ${manifest.name}?`}
          safe={cancel}
          onClose={() => setAsked(false)}
          buttons={
            <>
              <button ref={cancel} type="button" className="text" onClick={() => setAsked(false)}>
                Cancel
              </button>
              <button
                type="button"
                className="filled"
                onClick={() => {
                  setAsked(false);
                  void turn(plugin, false);
                }}
              >
                Turn off
              </button>
            </>
          }
        >
          <p>This stops {listed(running)}.</p>
        </Confirm>
      )}
    </>
  );
}

/** The screens that it can stand in for. Only the user gives it one. */
function InPlaceOf({ plugin: { id, manifest } }: { plugin: Plugin }) {
  const given = useStore(standIns);
  if (!manifest.replaces.length) return null;
  return (
    <>
      <h3>In the place of</h3>
      <ul className="plainlist">
        {manifest.replaces.map(({ screen }) => (
          <li key={screen}>
            <span>{SCREEN_NAMES[screen]}</span>
            <Switch isOn={given[screen] === id} label={`Use it in the place of ${SCREEN_NAMES[screen]}`} onChange={(isOn) => (isOn ? giveScreen(screen, id) : takeBack(screen))} />
          </li>
        ))}
      </ul>
    </>
  );
}

/** In one sentence, or below each other when a comma in one of them would mix them up. */
function Right({ text, items }: { text: string; items: string[] }) {
  const isList = items.length > 1 && items.some((one) => one.includes(','));
  return (
    <span>
      {text}
      {items.length > 0 && ':'} {!isList && listed(items)}
      {isList && (
        <ul>
          {items.map((one) => (
            <li key={one}>{one}</li>
          ))}
        </ul>
      )}
    </span>
  );
}

/** What it may do, its versions, where it came from, and how to be rid of it. */
function FromOutside({ plugin: { id, manifest }, outside, isMade }: { plugin: Plugin; outside: Outside; isMade: boolean }) {
  const { origin, versions, removed } = outside;
  const looked = { id, name: manifest.name, outside };
  const [isCopied, copy] = useCopy(origin.address);
  const [problem, setProblem] = useProblem();
  const [proposal, setProposal] = useState<PluginProposal | null>(null);
  const [busy, setBusy] = useState<'looking' | 'other' | null>(null);
  const [isAsked, setAsked] = useState(false);
  const cancel = useRef<HTMLButtonElement>(null);
  const rights = rightsOf(manifest, null);

  const act = async (what: 'looking' | 'other', work: () => Promise<unknown>, said?: string) => {
    if (busy) return;
    setBusy(what);
    setProblem(null);
    setProposal(null);
    try {
      await work();
      if (said) say(said);
    } catch (error) {
      setProblem(toProblem(error));
    }
    setBusy(null);
  };
  const isBusy = busy !== null || undefined;
  const goTo = (hash: string, version: string) =>
    act('other', async () => {
      const { proposal: wantsMore } = await request('usePluginVersion', { pluginId: id, hash });
      if (wantsMore) setProposal(wantsMore);
      else say(`${manifest.name} now uses version ${version}`);
    });

  if (removed) {
    return (
      <>
        <p>Removed. {removed.daysLeft > 0 ? `Puffin keeps it, with its data, for ${plural(removed.daysLeft, 'more day')} that you use Puffin.` : 'Today is the last day that Puffin keeps it.'}</p>
        {problem && <Notice problem={problem} />}
        <div className="row">
          <button type="button" className="tonal" aria-disabled={isBusy} onClick={() => void act('other', () => request('undoRemovePlugin', { pluginId: id }), `${manifest.name} is back`)}>
            Bring it back
          </button>
          <button type="button" className="text" aria-disabled={isBusy} onClick={() => setAsked(true)}>
            Remove for good
          </button>
        </div>
        {isAsked && (
          <Confirm
            title={`Remove ${manifest.name} for good?`}
            safe={cancel}
            onClose={() => setAsked(false)}
            buttons={
              <>
                <button ref={cancel} type="button" className="text" onClick={() => setAsked(false)}>
                  Cancel
                </button>
                <button
                  type="button"
                  className="filled"
                  onClick={() => {
                    setAsked(false);
                    void act('other', () => request('removePlugin', { pluginId: id, isForGood: true }), `${manifest.name} is gone`);
                  }}
                >
                  Remove
                </button>
              </>
            }
          >
            <p>What it kept goes too. You cannot get it back.</p>
          </Confirm>
        )}
      </>
    );
  }

  return (
    <>
      <h3>What it may do</h3>
      {rights.length ? (
        <ul className="can">
          {rights.map(({ id: right, text, items }, index) => (
            <li key={`${right} ${index}`}>
              <Icon name="check" />
              <Right text={text} items={items.map((one) => one.text)} />
            </li>
          ))}
        </ul>
      ) : (
        <p className="dim">It asked for no rights: nothing with your files, chats or the network.</p>
      )}
      <h3>Versions</h3>
      <ul className="plainlist">
        {versions.map(({ hash, version, installedAt }, at) => (
          <li key={hash}>
            <span>
              {version} <small className="dim">Added on {day(installedAt)}</small>
            </span>
            {at === 0 ? (
              <b>In use</b>
            ) : (
              <button type="button" className="text" aria-label={`Use version ${version}`} aria-disabled={isBusy} onClick={() => void goTo(hash, version)}>
                Use this version
              </button>
            )}
          </li>
        ))}
      </ul>
      {isMade ? (
        <>
          <h3>Share it</h3>
          <p>
            You made this here. Its files are a git repository of their own, in <code>{origin.address}</code>. Push that to a place such as GitHub, and others can add it by its address.
          </p>
          <button type="button" className="tonal own" onClick={copy}>
            <Icon name={isCopied ? 'check' : 'content_copy'} />
            {isCopied ? 'Copied' : 'Copy the folder'}
          </button>
        </>
      ) : (
        <p className="dim origin">
          From <code>{origin.address}</code>
          {origin.branch && `, branch ${origin.branch}`}. It only changes when you say so.
        </p>
      )}
      {busy === 'looking' && <p role="status">Looking for a newer version…</p>}
      {problem && <Notice problem={problem} />}
      {proposal && (
        <Found
          key={proposal.id}
          proposal={proposal}
          isKept={versions.some(({ hash }) => hash === proposal.hash)}
          askedId={id}
          onDone={(pluginId) => {
            sayTaken(looked, proposal, pluginId);
            setProposal(null);
          }}
        />
      )}
      <div className="row">
        {!isMade && <button type="button" className="tonal" aria-disabled={isBusy} onClick={() => void act('looking', async () => setProposal(await lookAgain(looked)))}>
          Look for updates
        </button>}
        <button type="button" className="text" aria-disabled={isBusy} onClick={() => void act('other', () => request('removePlugin', { pluginId: id }), `${manifest.name} is removed`)}>
          Remove
        </button>
      </div>
    </>
  );
}
