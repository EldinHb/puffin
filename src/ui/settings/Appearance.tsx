import type { ChangeEvent } from 'react';
import { useEngine } from '../client.ts';
import { Field } from '../components/Field.tsx';
import { Icon } from '../components/Icon.tsx';
import { AgentMark } from '../components/Mark.tsx';
import type { IconName } from '../icons/icons.ts';
import { useStore } from '../lib/store.ts';
import { plural } from '../lib/text.ts';
import { showSnack } from '../shell/state.ts';
import { hueOf, seedFromHue } from '../theme/colour.ts';
import { seedFromPicture } from '../theme/picture.ts';
import { appearance, chooseSeed, chooseTheme, lookNow, SEEDS, seedOf, setMode, STANDARD, themeNow, themesOf, type Mode, type ThemeChoice } from '../theme/theme.ts';
import { tokensOf } from '../theme/tokens.ts';
import { Placement } from './Placement.tsx';
import { highlight } from '../chat/markdown/highlight.ts';

const MODE_CHOICES: { mode: Mode; name: string; icon: IconName }[] = [
  { mode: 'light', name: 'Light', icon: 'light_mode' },
  { mode: 'dark', name: 'Dark', icon: 'dark_mode' },
  { mode: 'system', name: 'System', icon: 'contrast' },
];

export function Appearance() {
  const now = useStore(appearance);
  const { mode } = now;
  const seed = seedOf(now, useStore(themeNow));
  const themes = themesOf(useEngine((state) => state.plugins));
  const inUse = themes.some(({ id }) => id === now.theme) ? now.theme : STANDARD;
  const { moved } = useStore(lookNow);

  const takeFromPicture = async (event: ChangeEvent<HTMLInputElement>) => {
    const input = event.target;
    const [file] = input.files ?? [];
    if (!file) return;
    try {
      chooseSeed(await seedFromPicture(file));
    } catch {
      showSnack('That file is not a picture this app can read.');
    }
    input.value = '';
  };

  return (
    <>
      <h2>Appearance</h2>
      <Field label="Mode">
        <div className="seg" role="group" aria-label="Mode">
          {MODE_CHOICES.map((choice) => (
            <button key={choice.mode} type="button" aria-pressed={choice.mode === mode} onClick={() => setMode(choice.mode)}>
              <Icon name={choice.icon} />
              {choice.name}
            </button>
          ))}
        </div>
      </Field>
      <Field label="Colour" hint="One colour sets every colour in the app.">
        <div className="swatches" role="group" aria-label="Colour">
          {SEEDS.map((one) => (
            <button
              key={one.name}
              type="button"
              className="swatch"
              style={{ background: one.seed }}
              aria-pressed={one.seed === seed}
              aria-label={one.name}
              data-tip={one.name}
              onClick={() => chooseSeed(one.seed)}
            >
              <Icon name="check" />
            </button>
          ))}
        </div>
        <label className="hue">
          <span>Any colour</span>
          <input type="range" min={0} max={359} value={hueOf(seed) % 360} onChange={(event) => chooseSeed(seedFromHue(Number(event.target.value)))} />
        </label>
        <label className="tonal filebtn">
          <Icon name="image" />
          Take it from a picture
          <input type="file" accept="image/*" onChange={(event) => void takeFromPicture(event)} />
        </label>
      </Field>
      <Field label="Theme" hint="A theme can change shape, type, spacing, motion and icons too. Approvals always look the same.">
        <div className="themes" role="group" aria-label="Theme">
          {themes.map((one) => (
            <ThemeButton key={one.id} choice={one} isChosen={one.id === inUse} />
          ))}
        </div>
        {moved > 0 && (
          <p className="dim" role="status">
            {plural(moved, 'colour')} of this theme got another tone, so that you can read every text.
          </p>
        )}
      </Field>
      <Placement />
      <h3>How it looks</h3>
      <Demo />
    </>
  );
}

/** Shows a theme with its own type and shape, whichever theme is in use. */
function ThemeButton({ choice: { id, name, about, theme }, isChosen }: { choice: ThemeChoice; isChosen: boolean }) {
  const tokens = tokensOf(theme);
  const type = { fontFamily: tokens['font-display'], fontVariationSettings: `"ROND" ${tokens.rond}` };
  return (
    <button type="button" className="theme" aria-pressed={isChosen} onClick={() => chooseTheme(id)}>
      <span className="sample" style={{ borderRadius: `min(16px, ${tokens['r-l']})` }}>
        <b style={type}>Aa</b>
        {[1, 2, 3].map((line) => (
          <i key={line} style={{ borderRadius: tokens['r-s'] }} />
        ))}
      </span>
      <span>
        <b style={type}>{name}</b>
        <small>{about}</small>
      </span>
    </button>
  );
}

function Demo() {
  return (
    <section className="card demo" aria-label="How it looks">
      <h3>
        <Icon name="check_circle" filled className="good" />1 changed file
      </h3>
      <div className="lines">
        <DemoLine kind="del" code="  const today = now.toISOString()" />
        <DemoLine kind="add" code="  const today = dayIn(timeZone, now)" />
      </div>
      <p className="row">
        <AgentMark shape="a" icon="star" />
        <AgentMark shape="b" icon="database" isWorking />
        <AgentMark shape="c" icon="web" />
        <AgentMark shape="d" icon="rule" />
        <span className="dim">Agents, one at work</span>
      </p>
    </section>
  );
}

function DemoLine({ kind, code }: { kind: 'add' | 'del'; code: string }) {
  return (
    <div className={`c-${kind}`}>
      <span className="sign">{kind === 'add' ? '+' : '−'}</span>
      <code>
        {highlight(code, 'ts').map((piece, index) => (piece.kind === 'key' ? <b key={index}>{piece.text}</b> : piece.text))}
      </code>
    </div>
  );
}
