// Played data. `pull` is [number, state]. `now` is the branch that the chat goes on with, one in each repository.
const CASES = {
  one: {
    title: 'Show the last frost date', asked: 'Show the last frost date of each garden on its page.', said: 'The date is on the page of the garden now, under the weather. For a garden without a place it says that the date is not known.',
    branches: [{ name: 'fix/last-frost-date', repo: 'garden-planner', base: 'main', now: true, pull: [41, 'open'], last: 'Show the last frost date of a garden', at: 'Today, 11:20' }],
  },
  three: {
    title: 'Warn for frost at night', asked: 'The warning comes an hour late for gardens in Portugal.', said: 'It used the clock of the server. Now it uses the time zone of the garden, and there is a test with a garden in Porto.',
    branches: [
      { name: 'fix/frost-warning-time', repo: 'garden-planner', base: 'main', now: true, pull: [44, 'open'], last: 'Use the time zone of the garden', at: 'Today, 14:12' },
      { name: 'try/frost-map', repo: 'garden-planner', base: 'main', pull: null, last: 'Draw the coldest beds on the map', at: 'Yesterday, 16:40' },
      { name: 'feature/warn-per-bed', repo: 'garden-planner', base: 'main', pull: [39, 'merged'], last: 'Warn for each bed, not for the garden', at: '22 December' },
    ],
  },
  two: {
    title: 'Water from the soil sensor', asked: 'Use the soil sensor to decide when a bed needs water.', said: 'The API now gives the last reading of each sensor, and the planner uses it for the watering list.',
    branches: [
      { name: 'feature/water-by-sensor', repo: 'garden-planner', base: 'main', now: true, pull: [52, 'open'], last: 'Make the watering list from the sensors', at: 'Today, 10:05' },
      { name: 'feature/sensor-readings', repo: 'greenhouse-api', base: 'main', now: true, pull: [17, 'open'], last: 'Give the last reading of a sensor', at: 'Today, 10:05' },
      { name: 'fix/sensor-units', repo: 'greenhouse-api', base: 'main', pull: [15, 'merged'], last: 'Read humidity in percent', at: '23 December' },
    ],
  },
};
/** The other chats of the list, with their branches as solution B shows them. */
const OTHERS = [['Colours of the map', 'fix/map-colours', [36, 'merged']], ['Faster plant names', 'perf/plant-names', [43, 'open']], ['What does the planner cost?', null, null], ['Harvest dates by region', '2 branches', null]];
