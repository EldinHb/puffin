// Played data. `pull` is [number, state]. `now`: the chat goes on here. `is`: here, gone, behind, ahead or diverged, as in loadBranches.
const P = 'garden-planner', G = 'greenhouse-api';
const WARN = { name: 'fix/frost-warning-time', repo: P, now: true, pull: [44, 'open'], last: 'Use the time zone of the garden', at: 'Today, 14:12' };
const MAP = { name: 'try/frost-map', repo: P, last: 'Draw the coldest beds on the map', at: 'Yesterday, 16:40' };
const BED = { name: 'feature/warn-per-bed', repo: P, pull: [39, 'merged'], last: 'Warn for each bed, not for the garden', at: '22 December' };
const frost = { title: 'Warn for frost at night', asked: 'The warning comes an hour late for gardens in Portugal.', said: 'It used the clock of the server. Now it uses the time zone of the garden, and there is a test with a garden in Porto.' };
const CASES = {
  one: {
    title: 'Show the last frost date', asked: 'Show the last frost date of each garden on its page.', said: 'The date is on the page of the garden now, under the weather. For a garden without a place it says that the date is not known.',
    branches: [{ name: 'fix/last-frost-date', repo: P, now: true, pull: [41, 'open'], last: 'Show the last frost date of a garden', at: 'Today, 11:20' }],
  },
  three: { ...frost, branches: [WARN, MAP, BED] },
  two: {
    title: 'Water from the soil sensor', asked: 'Use the soil sensor to decide when a bed needs water.', said: 'The API now gives the last reading of each sensor, and the planner uses it for the watering list.',
    branches: [
      { name: 'feature/water-by-sensor', repo: P, now: true, pull: [52, 'open'], last: 'Make the watering list from the sensors', at: 'Today, 10:05' },
      { name: 'feature/water-by-sensor', repo: G, now: true, pull: [17, 'open'], last: 'Give the last reading of a sensor', at: 'Today, 10:05' },
      { name: 'fix/sensor-units', repo: G, last: 'Read humidity in percent', at: '23 December' },
    ],
  },
  push: { ...frost, branches: [{ ...WARN, is: 'ahead', push: ['Warn gardens in the Azores too', 'Say the time zone in the warning'] }, MAP, BED] },
  states: {
    ...frost, title: 'Tidy up the frost warnings',
    branches: [
      { ...WARN, is: 'behind' },
      { ...MAP, isOpen: true },
      { name: 'fix/frost-in-spring', repo: P, is: 'diverged', pull: [40, 'open'], last: 'Count nights from March', at: '21 December' },
      { name: 'feature/frost-by-mail', repo: P, is: 'gone', pull: [37, 'closed'], last: 'Send the warning by mail', at: '18 December' },
      BED,
    ],
  },
  locked: { ...frost, isBusy: 'The agent is working. You can choose another branch when it is done.', branches: [WARN, MAP, BED] },
  offline: { ...frost, problem: ['cloud_off', 'No connection, so this is how it was at 13:50. Puffin looks again by itself.'], branches: [WARN, MAP, BED] },
  signedout: { ...frost, problem: ['error', 'You are not signed in to GitHub, so Puffin cannot see how the pull requests are. Run <code>gh auth login</code> in a terminal. Puffin notices it by itself.'], branches: [{ ...WARN, pull: [44, 'unknown'] }, MAP, BED] },
  builds: { ...frost, hasResult: true, buildsOn: 'fix/frost-warning-time', branches: [WARN, MAP, BED] },
  separate: { ...frost, isSeparate: true, branches: [{ ...WARN, now: false }, MAP, BED] },
};
/** The other chats of the list: title, branches, pull requests, status. */
const OTHERS = [
  ['Colours of the map', ['fix/map-colours'], [[36, 'merged']]],
  ['Faster plant names', ['perf/plant-names'], [[43, 'open']], 'Working'],
  ['What does the planner cost?', [], []],
  ['Harvest dates by region', ['feature/harvest-by-region', 'fix/harvest-week'], [[31, 'open'], [33, 'open']]],
];
const MANY = [
  ['Import the plants of the old planner for gardens with several owners', ['feature/import-plants-of-the-old-planner'], [[48, 'open']], 'Needs you'],
  ['Which beds get sun?', [], []], ['Undo for a moved bed', ['fix/undo-a-moved-bed'], [[47, 'merged']]], ['Smaller pictures of plants', ['perf/smaller-plant-pictures'], []],
  ['Dutch names of vegetables', ['feature/dutch-names-of-vegetables'], [[45, 'closed']]], ['Print the plan of a year', ['feature/print-a-year', 'fix/print-margins', 'try/print-as-poster'], [[38, 'merged'], [46, 'open']]], ['Explain the tests', [], []],
];
const FIFTY = Array.from({ length: 50 }, (_, i) => MANY[i % MANY.length]);
