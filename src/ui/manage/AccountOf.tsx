import { useLayoutEffect, useRef, useState, type FocusEvent, type FormEvent, type ReactNode } from 'react';
import { comesBackTo, MICROSOFT, mayBePlain, onlyReadsWith, ProblemError, signInHost, toProblem, type Account, type GivenAccount, type Plugin, type WentWell } from '../../protocol/index.ts';
import { Notice } from '../chat/Notice.tsx';
import { request } from '../client.ts';
import { Icon } from '../components/Icon.tsx';
import { useProblem } from '../lib/problems.ts';
import { day, listed } from '../lib/text.ts';
import { useCopy } from '../shell/copy.ts';
import { say } from '../shell/state.ts';
import { theMac } from '../lib/here.ts';
import { OnlyThere } from './OnlyThere.tsx';

const textOf = (typed: FormDataEntryValue | null) => (typeof typed === 'string' ? typed.trim() : '');

const fine = async (work: Promise<WentWell>) => {
  const reply = await work;
  if (!reply.ok) throw new ProblemError(reply.problem.code, reply.problem.message, reply.problem.fix);
};

/** Where the user signs in for a plugin. The browser does that, and nothing of it is in the state of the window but how it went. */
export function AccountOf({ plugin: { id: pluginId, manifest, outside }, account }: { plugin: Plugin; account: Account }) {
  const given = outside!.accounts[account.id]!;
  const { hash } = outside!;
  const { state, filled, isPlain } = given;
  const [isChanging, setChanging] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useProblem();
  const { part, onFocus, onBlur } = useKeptFocus();
  const which = { pluginId, accountId: account.id };
  const site = signInHost(account);
  const isIn = state === 'in' || state === 'locked';
  const hasFields = account.client === undefined || account.fill.length > 0;

  const act = async (work: () => Promise<unknown>, said?: string) => {
    if (busy) return;
    setBusy(true);
    setProblem(null);
    try {
      await work();
      if (said) say(said);
    } catch (error) {
      setProblem(toProblem(error));
    }
    setBusy(false);
  };
  const signOut = () => void act(() => request('signOutPlugin', which), `Signed out of ${account.name}`);
  const signIn = () => fine(window.puffin.signIn({ ...which, hash }));
  const fill = (values: Record<string, string>, plain: boolean) => request('setPluginAccount', { ...which, hash, filled: values, isPlain: plain });
  const choosePlain = (plain: boolean) => void act(() => fill(filled, plain));

  return (
    <section ref={part} className="servicekey account" onFocus={onFocus} onBlur={onBlur} aria-label={`Account ${account.name}`}>
      <h3>{account.name}</h3>
      <State account={account} given={given} />
      {!window.puffin.here.secrets ? (
        <>
          <OnlyThere>{state === 'signing-in' ? `A sign-in goes on, on ${theMac()}.` : `You can only sign in on ${theMac()} itself, because the sign-in ends in a browser there.`}</OnlyThere>
          {problem && <Notice problem={problem} />}
          {(isIn || state === 'again' || state === 'lost') && (
            <div className="row">
              <button type="button" className="text" aria-disabled={busy || undefined} onClick={signOut}>
                Sign out
              </button>
            </div>
          )}
        </>
      ) : (
        <>
          {state === 'fill' || isChanging ? (
            <Fields
              account={account}
              filled={filled}
              busy={busy}
              onCancel={isChanging ? () => setChanging(false) : null}
              onSave={(values) => void act(async () => {
                await fill(values, isPlain);
                setChanging(false);
              })}
            />
          ) : (
            hasFields && state !== 'signing-in' && (
              <p className="dim">
                {[...(account.client === undefined ? [['ID of your app', filled.client]] : []), ...account.fill.map(({ id, name }) => [name, filled[id]])].map(([name, value]) => (
                  <span key={name} className="filledin">
                    {name}: <code>{value}</code>{' '}
                  </span>
                ))}
                <button type="button" className="text" data-change onClick={() => setChanging(true)}>
                  Change
                </button>
              </p>
            )
          )}
          {!isIn && state !== 'signing-in' && !isChanging && (
            <Register account={account} isPlain={isPlain} busy={busy} onPlain={choosePlain} />
          )}
          {state === 'signing-in' && (
            <Waiting
              isMicrosoft={site === MICROSOFT}
              canBePlain={mayBePlain(account) && !isPlain}
              busy={busy}
              onPaste={(address) => void act(() => fine(window.puffin.signInWith(address)))}
              onPlain={() => void act(async () => {
                await fine(window.puffin.cancelSignIn());
                await fill(filled, true);
                await signIn();
              })}
            />
          )}
          {problem && <Notice problem={problem} />}
          <div className="row" data-ways>
            {state === 'signing-in' ? (
              <button type="button" className="tonal" onClick={() => void window.puffin.cancelSignIn()}>
                Cancel
              </button>
            ) : (
              state !== 'fill' && !isIn && !isChanging && (
                <button type="button" className="tonal" aria-disabled={busy || undefined} onClick={() => void act(signIn)}>
                  {state === 'out' ? 'Sign in' : 'Sign in again'}
                </button>
              )
            )}
            {(isIn || state === 'again' || state === 'lost') && (
              <button type="button" className="text" aria-disabled={busy || undefined} onClick={signOut}>
                Sign out
              </button>
            )}
          </div>
          <p className="dim">
            You sign in in your own browser. {manifest.name} and your agents never see your password or the sign-in: Puffin adds it to requests to {listed(account.hosts)}, and to no other site. Signing out deletes it here. It does not take away what you allowed at {site}.
          </p>
        </>
      )}
    </section>
  );
}

/** When what had the focus goes away, also because the browser came back, the focus goes to what took its place. */
function useKeptFocus() {
  const part = useRef<HTMLElement>(null);
  const last = useRef<Element | null>(null);
  useLayoutEffect(() => {
    const gone = last.current;
    if (!gone || gone.isConnected) return;
    last.current = null;
    if (document.activeElement !== document.body) return;
    const ways = [gone.closest('.accountfields') && '[data-change]', '.accountfields input', '[data-ways] button'];
    const next = ways.flatMap((one) => (one && part.current?.querySelector<HTMLElement>(one)) || [])[0];
    next?.focus({ preventScroll: true });
  });
  return {
    part,
    onFocus: ({ target }: FocusEvent) => void (last.current = target),
    // While the user is in their browser it is still the place where they were.
    onBlur: () => {
      if (document.hasFocus()) last.current = null;
    },
  };
}

function State({ account, given: { state, problem, as, since, more } }: { account: Account; given: GivenAccount }) {
  const code = problem?.code ? ` It said ${problem.code}.` : '';
  const notice = (message: string, fix: string | null) => <Notice problem={{ code: 'no-account', message, fix }} />;
  return (
    <>
      {state === 'again' && notice(`${account.name} did not renew your sign-in.${code}`, 'Sign in again.')}
      {state === 'lost' && notice(`The keychain of ${theMac()} did not open, so Puffin cannot use this account.`, 'Unlock it and open Puffin again, or sign in again.')}
      {state !== 'again' && problem?.kind === 'admin' && notice(`An admin of your organisation has to approve this first.${code}`, 'Ask them, then sign in again.')}
      {state !== 'again' && problem?.kind === 'refused' && notice(`The sign-in was refused.${code}`, 'Look at what you filled in, or try it again.')}
      {state !== 'again' && problem?.kind === 'failed' && notice(`The sign-in did not work.${code}`, 'Look whether you are online, then try it again.')}
      {problem?.kind === 'late' && notice('The browser did not come back in 10 minutes.', 'Try it again.')}
      {(state === 'in' || state === 'locked') && (
        <p>
          <b>{as ? <>Signed in as <bdi>{as}</bdi></> : 'Signed in'}</b> <span className="dim">Since {day(since!)}.</span>
        </p>
      )}
      {state === 'out' && !problem && <p>You are not signed in.</p>}
      {state === 'in' && more.length > 0 && !onlyReadsWith(account, more) && <p>The site also allowed: <code>{more.join(', ')}</code>. So Puffin asks each time before an agent uses a tool of this plugin.</p>}
    </>
  );
}

function Fields({ account, filled, busy, onSave, onCancel }: { account: Account; filled: Record<string, string>; busy: boolean; onSave: (values: Record<string, string>) => void; onCancel: (() => void) | null }) {
  const fields = [...(account.client === undefined ? [{ id: 'client', name: 'ID of your app', hint: 'The application (client) ID' }] : []), ...account.fill];
  const save = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const typed = new FormData(event.currentTarget);
    onSave(Object.fromEntries(fields.flatMap(({ id }) => {
      const value = textOf(typed.get(id));
      return value ? [[id, value]] : [];
    })));
  };
  return (
    <form className="accountfields" onSubmit={save}>
      {fields.map(({ id, name, hint }) => (
        <label key={id}>
          {name}
          <input className="input" name={id} defaultValue={filled[id] ?? ''} placeholder={hint} autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false} />
        </label>
      ))}
      {account.client === undefined && <p className="dim">Only use the ID of an app of your own or of your organisation, and never one that a plugin tells you to use.</p>}
      <div className="row">
        <button type="submit" className="tonal" aria-disabled={busy || undefined}>
          Save
        </button>
        {onCancel && (
          <button type="button" className="text" onClick={onCancel}>
            Cancel
          </button>
        )}
      </div>
    </form>
  );
}

/** What has to be at the service before it works, and which of the two addresses their app has. */
function Register({ account, isPlain, busy, onPlain }: { account: Account; isPlain: boolean; busy: boolean; onPlain: (isPlain: boolean) => void }) {
  const address = comesBackTo(account, isPlain);
  const [isCopied, copy] = useCopy(address);
  const isMicrosoft = signInHost(account) === MICROSOFT;
  return (
    <>
      {mayBePlain(account) && (
        <div>
          <p id={`${account.id}-which`}>Which address does your app have?</p>
          <div className="seg" role="group" aria-labelledby={`${account.id}-which`}>
            {[false, true].map((plain) => (
              <button key={String(plain)} type="button" aria-pressed={plain === isPlain} aria-disabled={busy || undefined} onClick={() => plain !== isPlain && onPlain(plain)}>
                {comesBackTo(account, plain)}
                {!plain && ' (recommended)'}
              </button>
            ))}
          </div>
        </div>
      )}
      <p>
        {isMicrosoft ? (
          <>In the Microsoft Entra admin center, open your app registration, then <b>Authentication</b>. The platform <b>Mobile and desktop applications</b> needs exactly this address:</>
        ) : (
          <>At {signInHost(account)}, register this address for a desktop app:</>
        )}
      </p>
      <div className="row">
        <code>{address}</code>
        <button type="button" className="text" onClick={copy}>
          <Icon name={isCopied ? 'check' : 'content_copy'} />
          {isCopied ? 'Copied' : 'Copy'}
        </button>
      </div>
      <p>No secret is needed.</p>
    </>
  );
}

/** Some errors stay on a page of the service, and then the browser never comes back. */
function Waiting({ isMicrosoft, canBePlain, busy, onPaste, onPlain }: { isMicrosoft: boolean; canBePlain: boolean; busy: boolean; onPaste: (address: string) => void; onPlain: () => void }) {
  const paste = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    onPaste(textOf(new FormData(event.currentTarget).get('address')));
  };
  const lines: ReactNode[] = [
    ...(isMicrosoft
      ? [
          <>
            Does Microsoft say <b>AADSTS50011</b>? Then this address is not in your app registration, or not exactly so. Add it, or ask who looks after the app.
            {canBePlain && (
              <>
                {' '}
                If it only has <code>http://localhost</code>,{' '}
                <button type="button" className="text" aria-disabled={busy || undefined} onClick={onPlain}>
                  use http://localhost
                </button>
              </>
            )}
          </>,
        ]
      : []),
    'Does the browser say that an admin has to approve it? Then choose Cancel and ask them.',
  ];
  return (
    <>
      <p role="status">Your browser is open. Sign in there, and Puffin goes on by itself.</p>
      {lines.map((line, index) => (
        <p key={index} className="dim">
          {line}
        </p>
      ))}
      <details>
        <summary>The browser cannot open the last page</summary>
        <form className="row" onSubmit={paste}>
          <input className="input" name="address" autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false} aria-label="The address where the browser ended" placeholder="Paste the whole address where it ended" />
          <button type="submit" className="tonal" aria-disabled={busy || undefined}>
            Go on
          </button>
        </form>
      </details>
    </>
  );
}

export const needsAccount = ({ manifest, isOn, outside }: Plugin) => isOn && !!outside && !outside.removed && !outside.problem && manifest.accounts.some(({ id }) => ['fill', 'out', 'again', 'lost'].includes(outside.accounts[id]?.state ?? 'out'));
