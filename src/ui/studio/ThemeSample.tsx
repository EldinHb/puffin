import { useEffect, useMemo, useState } from 'react';
import { seedOfTheme, type Theme } from '../../protocol/index.ts';
import { request } from '../client.ts';
import { Icon } from '../components/Icon.tsx';
import { useStore } from '../lib/store.ts';
import { hasAllWeights } from '../theme/fonts.ts';
import { sampleRules } from '../theme/parts.ts';
import { appearance, coloursOf } from '../theme/theme.ts';
import { tokensOf } from '../theme/tokens.ts';

const PREFIX = 'Preview ';

/** With other names for the fonts that it brings, so that the same theme in use keeps its own. */
export function renamed(theme: Theme): Theme {
  const brought = new Map(theme.fonts?.map(({ name }) => [name.toLowerCase(), `${PREFIX}${name}`]));
  if (!brought.size) return theme;
  const named = (list: string[] | undefined) => list?.map((name) => brought.get(name.toLowerCase()) ?? name);
  const { font, 'font-display': display, 'font-code': code } = theme.sizes;
  return {
    ...theme,
    fonts: theme.fonts!.map((one) => ({ ...one, name: `${PREFIX}${one.name}` })),
    sizes: { ...theme.sizes, ...(font && { font: named(font) }), ...(display && { 'font-display': named(display) }), ...(code && { 'font-code': named(code) }) },
  };
}

/** Until they are here the letters are those of the next font, as with the theme itself. */
export function usePreviewFonts(pluginId: string, hash: string, theme: Theme | undefined) {
  const wanted = JSON.stringify(theme?.fonts ?? []);
  const key = `${hash} ${wanted}`;
  const [failed, setFailed] = useState<{ key: string; names: string[] }>({ key, names: [] });
  useEffect(() => {
    let isOver = false;
    const faces: FontFace[] = [];
    for (const { name, file } of JSON.parse(wanted) as { name: string; file: string }[]) {
      void (async () => {
        try {
          const { data } = await request('loadPluginFont', { pluginId, hash, file });
          const font = Uint8Array.from(atob(data), (one) => one.charCodeAt(0));
          const face = await new FontFace(`${PREFIX}${name}`, font, { weight: hasAllWeights(font) ? '1 1000' : 'normal' }).load();
          if (isOver) return;
          document.fonts.add(face);
          faces.push(face);
        } catch {
          if (!isOver) setFailed((now) => ({ key, names: [...(now.key === key ? now.names : []), name] }));
        }
      })();
    }
    return () => {
      isOver = true;
      for (const face of faces) document.fonts.delete(face);
    };
  }, [pluginId, hash, wanted, key]);
  return failed.key === key ? failed.names : [];
}

/** Real pieces of Puffin with this theme, small and only to look at. */
export function ThemeSample({ theme, name, isDark }: { theme: Theme; name: string; isDark: boolean }) {
  const seed = useStore(appearance, (now) => seedOfTheme(theme) ?? now.seed);
  const style = useMemo(() => {
    const tokens = { ...tokensOf(theme), ...coloursOf(theme, seed, isDark).colours };
    return { ...Object.fromEntries(Object.entries(tokens).map(([token, value]) => [`--${token}`, value])), colorScheme: isDark ? 'dark' : 'light' };
  }, [theme, seed, isDark]);
  useEffect(() => {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(sampleRules(theme));
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
    return () => {
      document.adoptedStyleSheets = document.adoptedStyleSheets.filter((one) => one !== sheet);
    };
  }, [theme]);

  return (
    <div className="themesample" role="img" aria-label={`Puffin with the theme ${name}, ${isDark ? 'dark' : 'light'}`} style={style} data-square={theme.sizes['r-full'] === 0 || undefined}>
      <div className="s-window" inert>
        <div className="s-rail">
          <button type="button" aria-current="true">
            <Icon name="forum" filled />
          </button>
          <button type="button">
            <Icon name="folder" />
          </button>
          <button type="button">
            <Icon name="settings" />
          </button>
        </div>
        <div className="s-side">
          <h3>garden-planner</h3>
          <button type="button" className="item cur">
            <span className="t">Plan the beds</span>
          </button>
          <button type="button" className="item">
            <span className="t">Water twice a week</span>
          </button>
        </div>
        <div className="s-pane">
          <div className="s-strip">
            <span className="s-tab" data-selected="">
              <Icon name="forum" /> Plan the beds
            </span>
          </div>
          <h2>A heading</h2>
          <p className="bubble">Where do the tomatoes go?</p>
          <p>
            Against the south wall. <span className="dim">Worked for 48 s</span>
          </p>
          <div className="code">
            <pre>
              <code>const sun = hours &gt; 6;</code>
            </pre>
          </div>
          <div className="card">
            <h3>
              <Icon name="check_circle" className="good" /> Ready
            </h3>
            <div className="row">
              <button type="button" className="filled">
                Yes
              </button>
              <button type="button" className="tonal">
                Later
              </button>
              <button type="button" className="text">
                No
              </button>
            </div>
          </div>
          <div className="s-composer">
            <span>Reply</span>
            <span className="chip">Claude</span>
          </div>
        </div>
      </div>
    </div>
  );
}
