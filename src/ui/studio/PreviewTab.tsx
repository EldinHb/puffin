import { useEffect, useId, useState, type CSSProperties } from 'react';
import { addsOf, toProblem, type Finding, type Manifest, type PluginProposal, type StudioPreview } from '../../protocol/index.ts';
import { sendText } from '../chat/actions.ts';
import { Notice } from '../chat/Notice.tsx';
import { isWorking } from '../chat/turns.ts';
import { loadChat, request, useEngine } from '../client.ts';
import { Icon } from '../components/Icon.tsx';
import { focusInside } from '../lib/focus.ts';
import { useProblem } from '../lib/problems.ts';
import { useStore } from '../lib/store.ts';
import { cx, plural } from '../lib/text.ts';
import { AddsList } from '../manage/AddsList.tsx';
import { PLUGIN } from '../manage/manage.ts';
import { useOther } from '../manage/other.ts';
import { Rights } from '../manage/Rights.tsx';
import { isTabInView, openTab, workspace, type Tab } from '../panes/workspace.ts';
import { openMenu, say } from '../shell/state.ts';
import { coloursNow, lookNow, stopTrying, tryOn, trying } from '../theme/theme.ts';
import { LivePanel } from './LivePanel.tsx';
import { acceptAndInstall } from './review.ts';
import { previews, screensOf, studioOf, titles } from './studio.ts';
import { renamed, ThemeSample, usePreviewFonts } from './ThemeSample.tsx';
import { theMac } from '../lib/here.ts';

/** What the user sees by themselves. The rest of what a plugin adds is said in words. */
const SEEN = ['name', 'theme', 'tab', 'category', 'replaces'];

/** What a plugin looks like while an agent makes it, and the way to install it. */
export function PreviewTab({ tab }: { tab: Tab }) {
  const chatId = tab.about!;
  const { value, state } = previews.use({ chatId });
  const name = value?.manifest?.name;
  useEffect(() => {
    if (name) titles.set((now) => (now[chatId] === name ? now : { ...now, [chatId]: name }));
  }, [chatId, name]);
  // After a restart only this tab can be open, and it has to know whether there is a result.
  const needsLoading = useEngine(({ chats }) => chats.get(chatId)?.loaded === false);
  useEffect(() => {
    if (needsLoading) void loadChat(chatId).catch(() => {}); // The chat itself says why.
  }, [chatId, needsLoading]);

  return (
    <div className="preview">
      {value?.manifest && window.puffin.bare === 'afar' ? (
        <div className="empty" role="status">
          <h2>This only shows on {theMac()}</h2>
          <p className="dim">Puffin does not draw plugins that you added on other devices. The agent goes on making it from here too.</p>
          <Findings chatId={chatId} findings={value.findings} />
        </div>
      ) : value?.manifest && value.hash ? (
        <Shown key={value.pluginId} tab={tab} value={value} manifest={value.manifest} hash={value.hash} />
      ) : (
        <div className="empty" role="status">
          {state?.is === 'refused' ? (
            <Notice problem={state.problem} />
          ) : (
            <>
              <h2>Nothing to see yet</h2>
              <p className="dim">{value?.findings.length ? 'It cannot be shown before this is repaired.' : 'It shows up here as soon as there is something.'}</p>
            </>
          )}
          {value && <Findings chatId={chatId} findings={value.findings} />}
        </div>
      )}
      {value && <Foot tab={tab} value={value} />}
    </div>
  );
}

function Shown({ tab, value: { pluginId, findings }, manifest, hash }: { tab: Tab; value: StudioPreview; manifest: Manifest; hash: string }) {
  const chatId = tab.about!;
  const isInView = useStore(workspace, () => isTabInView(tab.id));
  const windowIsDark = useStore(lookNow, () => document.documentElement.style.colorScheme === 'dark');
  const [mode, setMode] = useState<'light' | 'dark' | null>(null);
  const screens = screensOf(manifest);
  const [chosen, setChosen] = useState<string | null>(null);
  const screen = screens.find(({ file }) => file === chosen) ?? screens[0];
  const [size, setSize] = useState<'narrow' | 'wide' | null>(null);
  const isNarrow = size ? size === 'narrow' : (screen?.isAtSide ?? false);
  const isDark = mode ? mode === 'dark' : windowIsDark;
  const projectId = useEngine(({ chats }) => chats.get(chatId)?.chat.projectId ?? null);
  const { theme, layout } = manifest;
  const others = addsOf(manifest, null).filter(({ kind }) => !SEEN.includes(kind));
  // The place around it is in the same mode, so that it is seen as it will be.
  const style = (isDark === windowIsDark ? {} : { ...Object.fromEntries(Object.entries(coloursNow(isDark).colours).map(([token, colour]) => [`--${token}`, colour])), colorScheme: isDark ? 'dark' : 'light' }) as CSSProperties;

  return (
    <>
      <div className="prevbar">
        <span className="live">
          <Icon name="visibility" /> Live preview
        </span>
        {screens.length > 1 && (
          <button
            type="button"
            className="chip"
            aria-haspopup="menu"
            aria-label={`Screen: ${screen!.name}`}
            onClick={(event) => openMenu(event.currentTarget, 'Screen', screens.map(({ name, file, isAtSide }) => ({ text: name, sub: isAtSide ? 'At the side' : 'In a tab', checked: file === screen!.file, run: () => setChosen(file) })))}
          >
            <span>{screen!.name}</span>
            <Icon name="keyboard_arrow_down" />
          </button>
        )}
        <span className="grow" />
        {(screen ?? theme) && (
          <div className="seg small" role="group" aria-label="Mode">
            <button type="button" aria-pressed={!isDark} onClick={() => setMode('light')}>
              Light
            </button>
            <button type="button" aria-pressed={isDark} onClick={() => setMode('dark')}>
              Dark
            </button>
          </div>
        )}
        {screen && (
          <div className="seg small" role="group" aria-label="Width">
            <button type="button" aria-pressed={isNarrow} onClick={() => setSize('narrow')}>
              Narrow
            </button>
            <button type="button" aria-pressed={!isNarrow} onClick={() => setSize('wide')}>
              Wide
            </button>
          </div>
        )}
      </div>
      <Findings chatId={chatId} findings={findings} />
      {screen && (
        <div className="stage" style={style}>
          <div className={cx('frame', isNarrow && 'narrow')}>
            <LivePanel key={screen.file} pluginId={pluginId} hash={hash} file={screen.file} name={manifest.name} origin={{ projectId, chatId }} isInView={isInView} isOther={isDark !== windowIsDark} />
          </div>
        </div>
      )}
      {theme && <ThemePart tab={tab} pluginId={pluginId} hash={hash} manifest={{ ...manifest, theme }} layout={layout ?? null} isDark={isDark} hasMore={screen !== undefined} />}
      {others.length > 0 && (
        <section className={cx('also', !screen && !theme && 'alone')} aria-label="What it adds" tabIndex={0}>
          <h3>{screen || theme ? 'It also adds' : 'It adds'}</h3>
          <AddsList adds={others} />
        </section>
      )}
    </>
  );
}

function ThemePart({ pluginId, hash, manifest: { theme, name }, layout, isDark, hasMore }: { tab: Tab; pluginId: string; hash: string; manifest: Manifest & { theme: NonNullable<Manifest['theme']> }; layout: Manifest['layout'] | null; isDark: boolean; hasMore: boolean }) {
  const failed = usePreviewFonts(pluginId, hash, theme);
  // The same words give the same theme, so that a change elsewhere in the plugin draws nothing anew.
  const [own, setOwn] = useState(() => renamed(theme));
  const next = JSON.stringify(renamed(theme));
  if (next !== JSON.stringify(own)) setOwn(JSON.parse(next) as typeof own);
  const isTrying = useStore(trying) !== null;
  // A change shows in the window too, and the time begins again.
  useEffect(() => {
    if (trying.get()) tryOn(own, layout ?? null);
  }, [own, layout]);
  useEffect(() => stopTrying, []);
  return (
    <div className={cx('stage', hasMore && 'second')}>
      <ThemeSample theme={own} name={name} isDark={isDark} />
      {failed.length > 0 && <p className="dim">The font {failed.join(', ')} cannot be used.</p>}
      <button type="button" className="tonal" onClick={() => (isTrying ? stopTrying() : tryOn(own, layout ?? null))}>
        {isTrying ? 'Go back to your own look' : 'Try it on the whole window'}
      </button>
      <p className="dim" role="status">
        {isTrying ? 'It goes back by itself after a minute.' : ''}
      </p>
    </div>
  );
}

/** What the checker found. What is an error keeps the plugin from being installed. */
function Findings({ chatId, findings }: { chatId: string; findings: Finding[] }) {
  const isBusy = useEngine(({ chats }) => {
    const chat = chats.get(chatId);
    return chat !== undefined && isWorking(chat);
  });
  if (!findings.length) return null;
  const errors = findings.filter(({ level }) => level === 'error').length;
  const ask = () => {
    void sendText(chatId, `The preview of the plugin says this. Please repair it:\n\n${findings.map(({ where, message }) => `- ${where && `${where}: `}${message}`).join('\n')}`);
  };
  return (
    <section className="prevfindings" aria-label="What Puffin found" tabIndex={0}>
      <h3>{errors ? `${plural(errors, 'thing')} to repair first` : `${plural(findings.length, 'thing')} to look at`}</h3>
      <ul className="findings">
        {findings.map(({ level, where, message }, index) => (
          <li key={index}>
            <Icon name="error" className={level === 'error' ? 'problem' : undefined} />
            <span>
              {message}
              {where && <code>{where}</code>}
            </span>
          </li>
        ))}
      </ul>
      {isBusy ? (
        <p className="dim">The agent is still at work.</p>
      ) : (
        <button type="button" className="tonal" onClick={ask}>
          Ask the agent to repair it
        </button>
      )}
    </section>
  );
}

function Foot({ tab, value: { hash, manifest, findings } }: { tab: Tab; value: StudioPreview }) {
  const chatId = tab.about!;
  const pluginId = useEngine((state) => studioOf(chatId, state)?.studio);
  const installed = useEngine(({ plugins }) => plugins.find(({ id, outside }) => id === pluginId && outside && !outside.removed));
  const isBusy = useEngine(({ chats }) => {
    const chat = chats.get(chatId);
    return chat !== undefined && isWorking(chat);
  });
  const [proposal, setProposal] = useState<PluginProposal | null>(null);
  const [doing, setDoing] = useState<'looking' | 'installing' | null>(null);
  const [problem, setProblem] = useProblem();
  const why = useId();
  const hasError = !manifest || findings.some(({ level }) => level === 'error');
  const isInUse = installed !== undefined && installed.outside!.hash === hash;
  const now = installed?.manifest.version;
  const status = isBusy ? 'Still being made' : hasError ? 'Cannot be installed yet' : !installed ? 'Not installed' : isInUse ? `Version ${now} is installed` : `Version ${now} is installed. This is newer.`;
  const cannot = isBusy || hasError;

  const step = async (what: 'looking' | 'installing', work: () => Promise<void>) => {
    setDoing(what);
    setProblem(null);
    try {
      await work();
    } catch (error) {
      setProblem(toProblem(error) );
    }
    setDoing(null);
  };
  const other = useOther(proposal);
  const review = () =>
    step('looking', async () => {
      const { proposal: found } = await request('lookAtStudio', { chatId });
      if (found.isSame) say('This version is installed already');
      else if (found.mayInstall) setProposal(found);
      else setProblem({ code: 'invalid', message: found.findings.find(({ level }) => level === 'error')?.message ?? 'This cannot be installed yet.', fix: 'Ask the agent to repair it.' });
    });
  const install = (which: PluginProposal) =>
    step('installing', async () => {
      const id = await acceptAndInstall(chatId, which);
      setProposal(null);
      say(`${which.manifest!.name} is installed`);
      focusInside(openTab(PLUGIN, id, { beside: tab.id }).id); // It says where the plugin is now.
    });

  return (
    <div className="prevfoot">
      {problem && !proposal && <Notice problem={problem} />}
      <span id={why} className="dim" role="status">
        {status}
      </span>
      {isInUse && !isBusy ? (
        <button type="button" className="tonal" onClick={() => focusInside(openTab(PLUGIN, installed.id, { beside: tab.id }).id)}>
          Show plugin
        </button>
      ) : (
        <button type="button" className="filled" aria-disabled={cannot || doing !== null || undefined} aria-describedby={why} onClick={() => cannot || doing || void review()}>
          {installed ? 'Review and update' : 'Review and install'}
        </button>
      )}
      {proposal && (
        <Rights
          proposal={proposal}
          other={other}
          isKept={false}
          manifest={proposal.manifest!}
          isBusy={doing !== null}
          problem={problem}
          onYes={() => void install(proposal)}
          onClose={() => {
            setProposal(null);
            setProblem(null);
          }}
        />
      )}
    </div>
  );
}
