import { useEffect, useState } from 'react';
import type { When } from '../../../plugins/schedules/contract.ts';
import { Chip } from '../../chat/Composer.tsx';
import { Icon } from '../../components/Icon.tsx';
import { listed, plural } from '../../lib/text.ts';
import { openMenu, say } from '../../shell/state.ts';
import { toggleDay, whenAs, whenProblem } from './draft.ts';
import { link } from './schedules.ts';
import { atMoment } from './words.ts';

const KINDS: { kind: When['kind']; name: string }[] = [
  { kind: 'days', name: 'Days' },
  { kind: 'hours', name: 'Hours' },
  { kind: 'month', name: 'Month' },
  { kind: 'once', name: 'Once' },
];
const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const HOURS = [1, 2, 3, 4, 6, 8, 12];
const LAST_DAY = 31;

const dateOf = (at: Date) => [at.getFullYear(), String(at.getMonth() + 1).padStart(2, '0'), String(at.getDate()).padStart(2, '0')].join('-');
const tomorrow = () => {
  const at = new Date();
  at.setDate(at.getDate() + 1);
  return dateOf(at);
};

export function WhenField({ when, onChange }: { when: When; onChange: (when: When) => void }) {
  return (
    <>
      <div className="seg" role="group" aria-label="How often">
        {KINDS.map(({ kind, name }) => (
          <button key={kind} type="button" aria-pressed={kind === when.kind} onClick={() => onChange(whenAs(kind, when, tomorrow()))}>
            {name}
          </button>
        ))}
      </div>
      {'days' in when && <Days days={when.days} onChange={(days) => onChange({ ...when, days })} />}
      <div className="row">
        {when.kind === 'hours' && <Hours when={when} onChange={onChange} />}
        {when.kind === 'month' && (
          <Chip
            label={`Day of the month: ${when.day === LAST_DAY ? 'last' : when.day}`}
            onOpen={(anchor) =>
              openMenu(
                anchor,
                'Day of the month',
                Array.from({ length: LAST_DAY }, (_, index) => ({ text: index + 1 === LAST_DAY ? 'The last day' : `Day ${index + 1}`, checked: index + 1 === when.day, run: () => onChange({ ...when, day: index + 1 }) })),
              )
            }
          >
            {when.day === LAST_DAY ? 'The last day' : `Day ${when.day}`}
          </Chip>
        )}
        {when.kind === 'once' && <input type="date" className="input" aria-label="Date" min={dateOf(new Date())} value={when.date} onChange={(event) => onChange({ ...when, date: event.target.value })} />}
        {'time' in when && <Time label="Time" value={when.time} onChange={(time) => onChange({ ...when, time })} />}
      </div>
      <Preview when={when} />
    </>
  );
}

const Time = ({ label, value, onChange }: { label: string; value: string; onChange: (time: string) => void }) => (
  <input type="time" className="input" aria-label={label} value={value} onChange={(event) => onChange(event.target.value)} />
);

function Days({ days, onChange }: { days: number[]; onChange: (days: number[]) => void }) {
  return (
    <div className="days" role="group" aria-label="On these days">
      {DAYS.map((name, index) => (
        <button
          key={name}
          type="button"
          aria-pressed={days.includes(index + 1)}
          aria-label={name}
          data-tip={name}
          onClick={() => {
            const next = toggleDay(days, index + 1);
            if (next) onChange(next);
            else say('It needs at least one day.');
          }}
        >
          {name.slice(0, 2)}
        </button>
      ))}
    </div>
  );
}

function Hours({ when, onChange }: { when: Extract<When, { kind: 'hours' }>; onChange: (when: When) => void }) {
  const { every, between } = when;
  const inWords = (hours: number) => (hours === 1 ? 'Every hour' : `Every ${plural(hours, 'hour')}`);
  return (
    <>
      <Chip label={inWords(every)} onOpen={(anchor) => openMenu(anchor, 'How often', HOURS.map((hours) => ({ text: inWords(hours), checked: hours === every, run: () => onChange({ ...when, every: hours }) })))}>
        {inWords(every)}
      </Chip>
      <Chip
        label={between ? 'Between two times' : 'All day'}
        onOpen={(anchor) =>
          openMenu(anchor, 'Hours of the day', [
            { text: 'All day', checked: !between, run: () => onChange({ ...when, between: null }) },
            { text: 'Between two times', checked: between !== null, run: () => onChange({ ...when, between: between ?? { from: '09:00', to: '17:00' } }) },
          ])
        }
      >
        {between ? 'Between' : 'All day'}
      </Chip>
      {between && (
        <>
          <Time label="From" value={between.from} onChange={(from) => onChange({ ...when, between: { ...between, from } })} />
          <span>and</span>
          <Time label="Until" value={between.to} onChange={(to) => onChange({ ...when, between: { ...between, to } })} />
        </>
      )}
    </>
  );
}

/** What this comes down to, in the words of the engine. */
function Preview({ when }: { when: When }) {
  const [seen, setSeen] = useState<string | null>(null);
  const key = JSON.stringify(when);
  const wrong = whenProblem(when);
  useEffect(() => {
    if (wrong) return;
    let isOld = false;
    link.call('preview', { when: JSON.parse(key) as When }).then(
      ({ words, next }) => !isOld && setSeen(next.length ? `${words}. Next: ${listed(next.map(atMoment))}.` : 'This time is over already. Choose a later one.'),
      () => {}, // Saving says what is wrong.
    );
    return () => {
      isOld = true;
    };
  }, [key, wrong]);
  if (wrong)
    return (
      <p className="dim" role="status">
        <Icon name="error" /> {wrong}
      </p>
    );
  return (
    <p className="dim" role="status">
      {seen}
    </p>
  );
}
