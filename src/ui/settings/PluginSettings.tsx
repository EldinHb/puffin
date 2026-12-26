import { useState } from 'react';
import { fieldValues, fitsField, toProblem, type FieldValue, type Plugin, type PluginField } from '../../protocol/index.ts';
import { Notice } from '../chat/Notice.tsx';
import { request, useEngine } from '../client.ts';
import { Field } from '../components/Field.tsx';
import { Switch } from '../components/Switch.tsx';
import { useProblem } from '../lib/problems.ts';
import { openMenu } from '../shell/state.ts';

/** The choices of a plugin from outside. Puffin draws and keeps them, and the plugin only reads them. */
export function PluginSettings({ pluginId }: { pluginId: string }) {
  const plugin = useEngine((state) => state.plugins.find(({ id }) => id === pluginId));
  return plugin?.outside ? <Fields plugin={plugin} chosen={plugin.outside.settings} /> : null;
}

function Fields({ plugin: { id: pluginId, manifest }, chosen }: { plugin: Plugin; chosen: Record<string, FieldValue> }) {
  const [problem, setProblem] = useProblem();
  const values = fieldValues(manifest.settings, chosen);
  const set = async (field: string, value: FieldValue) => {
    setProblem(null);
    try {
      await request('setPluginField', { pluginId, field, value });
    } catch (error) {
      setProblem(toProblem(error));
    }
  };
  return (
    <>
      <h2 dir="auto">{manifest.name}</h2>
      <p className="dim">For the plugin that you added. Puffin keeps these, and only the plugin reads them.</p>
      {manifest.settings.map((field) => (
        <Field key={field.id} label={field.name} hint={field.about}>
          <Control field={field} value={values[field.id]!} onChange={(value) => void set(field.id, value)} />
        </Field>
      ))}
      {problem && <Notice problem={problem} />}
    </>
  );
}

/** With more choices than this they are in a menu. */
const MOST_BESIDE = 3;

function Control({ field, value, onChange }: { field: PluginField; value: FieldValue; onChange: (value: FieldValue) => void }) {
  if (field.type === 'switch') return <Switch isOn={value === true} label={field.name} onChange={onChange} />;
  if (field.type !== 'choice') return <Typed key={String(value)} field={field} value={String(value)} onChange={onChange} />;
  if (field.choices.length <= MOST_BESIDE) {
    return (
      <div className="seg" role="group" aria-label={field.name}>
        {field.choices.map((one) => (
          <button key={one.value} type="button" aria-pressed={one.value === value} onClick={() => onChange(one.value)}>
            {one.name}
          </button>
        ))}
      </div>
    );
  }
  const chosen = field.choices.find((one) => one.value === value)?.name;
  return (
    <button
      type="button"
      className="tonal"
      aria-haspopup="menu"
      aria-label={`${field.name}: ${chosen}`}
      onClick={(event) => openMenu(event.currentTarget, field.name, field.choices.map((one) => ({ text: one.name, checked: one.value === value, run: () => onChange(one.value) })))}
    >
      {chosen}
    </button>
  );
}

/** Text or a number. It counts when you leave the box or press Enter. */
function Typed({ field, value, onChange }: { field: Extract<PluginField, { type: 'text' | 'number' }>; value: string; onChange: (value: FieldValue) => void }) {
  const [text, setText] = useState(value);
  const typed = field.type === 'number' ? (text.trim() ? Number(text) : NaN) : text;
  const isWrong = !fitsField(field, typed);
  const take = () => {
    if (!isWrong && text !== value) onChange(typed);
  };
  return (
    <>
      <input
        className="input"
        inputMode={field.type === 'number' ? 'decimal' : undefined}
        aria-label={field.name}
        aria-invalid={isWrong}
        value={text}
        onChange={(event) => setText(event.target.value)}
        onBlur={take}
        onKeyDown={(event) => event.key === 'Enter' && !event.nativeEvent.isComposing && take()}
      />
      {isWrong && (
        <p className="dim" role="status">
          {wanted(field)} Until then {value || 'an empty text'} counts.
        </p>
      )}
    </>
  );
}

function wanted(field: Extract<PluginField, { type: 'text' | 'number' }>) {
  if (field.type === 'text') return 'Use at most 1000 characters, all of them visible.';
  const { min, max } = field;
  if (min !== undefined && max !== undefined) return `Type a number from ${min} to ${max}.`;
  return min !== undefined ? `Type a number of ${min} or more.` : max !== undefined ? `Type a number of ${max} or less.` : 'Type a number.';
}
