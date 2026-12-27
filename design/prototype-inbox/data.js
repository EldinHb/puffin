// Made-up data. The user is sam, colleagues are noor, mila, ravi and tom.
const ME = 'sam';

const ITEMS = {
  question: { kind: 'question', icon: 'help', title: 'Should the warning also cover wind?', chat: 'Frost warning at night', project: 'garden-planner', at: '12 min',
    said: 'The forecast has wind too. Cold wind dries out young plants, but it was not in what you asked.',
    options: [['Only frost', 'As you asked. Smaller, and done in this turn.'], ['Frost and wind', 'One more setting, and about 80 lines more.']] },
  approval: { kind: 'approval', icon: 'shield', title: 'Approve: Run a command', chat: 'Compare dates across zones', project: 'garden-planner', at: '9 min',
    said: 'I need one more package for this.', what: 'Run a command', detail: 'npm install date-fns', reason: 'It downloads from the internet.', note: 'I need this to compare dates.' },
  disagree: { kind: 'disagree', icon: 'merge', title: 'noor and the agent do not agree', chat: 'Use the time zone of the garden', project: 'garden-planner', pr: 41, at: '4 min' },
  result: { kind: 'result', icon: 'check_circle', title: 'Ready to accept', chat: 'Show the lowest temperature', project: 'garden-planner', at: '25 min',
    said: 'The page of a garden now shows the lowest temperature of the coming night, with the hour.',
    files: [['src/garden/page.tsx', 24, 3], ['src/forecast/lowest.ts', 31, 0], ['tests/lowest.test.ts', 40, 0]] },
  review: { kind: 'review', icon: 'checklist', title: 'Reviewed. Nothing found', chat: 'mila: “Correct the names of three plants”', project: 'garden-planner', pr: 38, at: '18 min' },
  bundle: { kind: 'bundle', icon: 'checklist', title: '5 reviews to look at', chat: 'Pull requests of others', project: 'greenhouse-api', at: '40 min' },
  merge: { kind: 'merge', icon: 'merge', title: 'Ready to merge', chat: 'Read the soil data once', project: 'garden-planner', pr: 36, at: '2 min' },
  prepared: { kind: 'prepared', icon: 'arrow_upward', title: 'Ready to push and answer', chat: 'Faster plant names', project: 'garden-planner', pr: 44, at: '7 min' },
  answer: { kind: 'answer', icon: 'forum', title: 'Has answered', chat: 'Why is the build slow?', project: 'garden-planner', at: '31 min',
    said: 'Most of the time goes to the pictures of plants: 41 of 58 seconds. They are made smaller on every build, also when nothing changed.\n\nShall I keep the small ones between builds?' },
  schedule: { kind: 'schedule', icon: 'schedule', title: 'Cannot start', chat: 'Look for old packages', project: 'garden-planner', at: '2 h' },
  signin: { kind: 'signin', icon: 'error', title: 'Sign in to GitHub again', chat: 'Pull requests wait until then', project: '', at: '1 h' },
  limit: { kind: 'agentlimit', icon: 'pause_circle', title: 'Claude Code is at its limit', chat: '7 pull requests wait', project: '', at: '6 min' },
};
// Questions that the agent does not wait for, and what it does until there is an answer.
Object.assign(ITEMS, {
  old: { kind: 'question', icon: 'help', title: 'How long should old readings stay?', chat: 'Store the sensor readings', project: 'garden-planner', at: '14 min', meanwhile: 'I keep them for 30 days.',
    said: 'I go on with the page that shows them.', options: [['One year', 'You can compare two summers. About 40 MB for a garden.'], ['For ever', 'Nothing is lost. It grows by 40 MB a year.']] },
  broken: { kind: 'question', icon: 'help', title: 'Should a broken sensor send a mail?', chat: 'Store the sensor readings', project: 'garden-planner', at: '3 min', meanwhile: 'It only shows a line on the page.',
    said: 'The page now shows when a sensor is silent.', options: [['A mail at once', 'One for each sensor, at most once a day.'], ['In the mail of the morning', 'Together with the frost warning.']] },
});
const NORMAL = ['question', 'approval', 'disagree', 'result', 'review', 'bundle'];
const EVERY = ['question', 'approval', 'disagree', 'schedule', 'result', 'answer', 'prepared', 'merge', 'review', 'bundle'];
const FLOOD = ['question', 'disagree', 'bundle'];

const BUNDLE = [
  [212, 'Ask for the weather in parts', 'ravi', 184, 40, '2 comments', 'The parts come one after the other. Together would be faster.'],
  [214, 'Keep sign-ins for a week', 'noor', 61, 12, '1 comment', 'A stolen sign-in now also works for a week.'],
  [215, 'New version of the web server', 'tom', 9, 9, 'Nothing found', 'It changes package.json, so it always comes to you.'],
  [217, 'Move the watering plan', 'ravi', 420, 388, '4 comments', 'Too large to be sure. Nobody tested the last day of a month.'],
  [218, 'Say when a sensor is empty', 'mila', 33, 4, 'Nothing found', 'It changes code, and your rules allow only documentation and texts.'],
];
const MANY = [...BUNDLE, ...['Rename the soil fields', 'Cache the map of a garden', 'Count rain per hour', 'Log less in tests', 'Split the sensor job', 'Faster start of the API', 'Read frost from two places', 'Close old connections', 'Check the size of a photo'].map((title, i) => [220 + i, title, ['ravi', 'tom', 'noor'][i % 3], 40 + i * 23, 8 + i * 5, i % 3 ? `${i % 3} comment${i % 3 > 1 ? 's' : ''}` : 'Nothing found', 'It changes code.'])];

// What Puffin did. "out" is what others can see, under the name of the user.
const DONE = [
  { out: true, icon: 'check_circle', text: 'Approved 3 pull requests', rows: [
    ['Explain how to add a sensor', 'greenhouse-api 209, of mila. 34 lines, only documentation, checks passed', '13:12'],
    ['Explain the last day of a month', 'greenhouse-api 211, of ravi. 52 lines, only documentation, checks passed', '12:40'],
    ['Spelling in the start page', 'greenhouse-api 207, of noor. 4 lines, only texts, checks passed', '10:05']] },
  { out: true, icon: 'arrow_upward', text: 'Pushed 3 times and answered 5 comments', rows: [
    ['Use the time zone of the garden', 'garden-planner 41. Round 2 for noor: 1 fixed, 1 answered with a no', '13:20'],
    ['Read the soil data once', 'garden-planner 36. Round 1 for tom: 3 fixed and marked as solved', '11:48'],
    ['Read the soil data once', 'garden-planner 36. Round 2: 1 failed check fixed', '11:02']] },
  { out: true, icon: 'merge', text: 'Merged 1 pull request', rows: [
    ['Show the hour of sunrise', 'greenhouse-api 203, yours. ravi approved this commit, 8 checks passed on it', '12:15']] },
  { out: false, icon: 'visibility', text: 'Reviewed 6 pull requests, and posted nothing', rows: [
    ['Correct the names of three plants', 'garden-planner 38, of mila. Waits for you', '12:58'],
    ['5 of greenhouse-api', 'Wait for you, as one line', '12:31']] },
  { out: false, icon: 'schedule', text: '2 scheduled runs changed nothing', rows: [
    ['Look for old packages', 'garden-planner', '10:00'], ['Read the errors of last night', 'greenhouse-api', '09:30']] },
];
const DONE_MANY = [
  { out: true, icon: 'check_circle', text: 'Approved 12 pull requests', rows: [...DONE[0].rows, ...Array.from({ length: 9 }, (_, i) => [['New words in Dutch', 'Explain the sensor file', 'Words for an empty garden'][i % 3], `greenhouse-api ${230 + i}, of ${['mila', 'ravi', 'tom'][i % 3]}. ${8 + i * 9} lines, only ${['texts', 'documentation', 'texts'][i % 3]}, checks passed`, `14:${50 - i * 4}`])] },
  DONE[1], DONE[2],
  { out: false, icon: 'visibility', text: 'Reviewed 14 pull requests, and posted nothing', rows: [['14 of greenhouse-api', 'Wait for you, as one line', '14:52']] },
  DONE[4],
];

const PULLS = [
  { n: 41, title: 'Use the time zone of the garden', repo: 'garden-planner', by: ME, group: 'you', says: 'noor and the agent do not agree' },
  { n: 38, title: 'Correct the names of three plants', repo: 'garden-planner', by: 'mila', group: 'you', says: 'Reviewed. Nothing found' },
  { n: 212, title: 'Ask for the weather in parts', repo: 'greenhouse-api', by: 'ravi', group: 'you', says: 'Reviewed. 2 comments' },
  { n: 214, title: 'Keep sign-ins for a week', repo: 'greenhouse-api', by: 'noor', group: 'you', says: 'Reviewed. 1 comment' },
  { n: 215, title: 'New version of the web server', repo: 'greenhouse-api', by: 'tom', group: 'you', says: 'Reviewed. Nothing found' },
  { n: 217, title: 'Move the watering plan', repo: 'greenhouse-api', by: 'ravi', group: 'you', says: 'Reviewed. 4 comments' },
  { n: 218, title: 'Say when a sensor is empty', repo: 'greenhouse-api', by: 'mila', group: 'you', says: 'Reviewed. Nothing found' },
  { n: 43, title: 'Warn two days before frost', repo: 'garden-planner', by: ME, group: 'agent', says: 'Works on 2 comments of tom, round 1 of 3' },
  { n: 219, title: 'Send the plan by mail', repo: 'greenhouse-api', by: 'noor', group: 'agent', says: 'Reviews it now' },
  { n: 220, title: 'Rename the soil fields', repo: 'greenhouse-api', by: 'ravi', group: 'agent', says: 'Waits for its turn' },
  { n: 36, title: 'Read the soil data once', repo: 'garden-planner', by: ME, group: 'others', says: 'Checks run now' },
  { n: 44, title: 'Faster plant names', repo: 'garden-planner', by: ME, group: 'others', says: 'Waits for a review of ravi' },
  { n: 209, title: 'Explain how to add a sensor', repo: 'greenhouse-api', by: 'mila', group: 'done', says: 'Approved by itself, 13:12' },
  { n: 203, title: 'Show the hour of sunrise', repo: 'greenhouse-api', by: ME, group: 'done', says: 'Merged by itself, 12:15' },
];

const THREADS = [
  { id: 't1', where: 'src/frost/warning.ts:42', said: [
    ['noor', '10:12', 'Keep the time zone with the garden. Now every page has to ask for it.'],
    [ME, '10:31', 'The time zone follows from the address, so a second copy can become wrong when the garden moves.', true],
    ['noor', '11:05', 'I still want it in the garden. That address never changes.'],
    [ME, '11:24', 'It is one request for all gardens on a page, and it is kept for a day. I would leave it as it is.', true],
    ['noor', '13:16', 'Gardens do not move. Asking each time costs a request per page.']] },
  { id: 't2', where: 'tests/warning.test.ts:8', said: [['noor', '10:14', 'Please add a test with a garden in Tokyo.'], [ME, '10:31', 'Done, with one for Honolulu too.', true]], solved: true },
  { id: 't3', where: null, said: [['ravi', '12:02', 'Does this also count for the mail of the morning?']] },
];

// For the trial: what came in, in the last days, and what the user did with it.
const TRIAL = [
  { n: 38, title: 'Correct the names of three plants', by: 'mila', lines: 6, kinds: ['text'], found: 0, you: null },
  { n: 37, title: 'Explain the frost warning', by: 'noor', lines: 48, kinds: ['docs'], found: 0, you: 'approved' },
  { n: 35, title: 'Test gardens without a sensor', by: 'ravi', lines: 86, kinds: ['tests'], found: 0, you: 'approved' },
  { n: 34, title: 'Faster start of the page', by: 'ravi', lines: 64, kinds: ['code'], found: 0, you: 'approved' },
  { n: 33, title: 'Dutch words for the settings', by: 'mila', lines: 71, kinds: ['text'], found: 0, you: 'approved' },
  { n: 32, title: 'Say how to set up the database', by: 'tom', lines: 22, kinds: ['docs'], path: 'docs/setup/database.md', found: 0, you: 'asked' },
  { n: 31, title: 'New icons', by: 'mila', lines: 18, kinds: ['code'], found: 0, you: 'approved' },
  { n: 30, title: 'Move the watering plan', by: 'ravi', lines: 612, kinds: ['code', 'tests'], found: 4, you: 'asked' },
  { n: 29, title: 'Test the last frost of May', by: 'noor', lines: 39, kinds: ['tests'], found: 0, you: 'approved' },
  { n: 28, title: 'Run the checks at night', by: 'tom', lines: 9, kinds: ['code'], path: '.github/workflows/night.yml', always: 'It changes a workflow', found: 0, you: 'approved' },
  { n: 27, title: 'Explain the colours', by: 'mila', lines: 15, kinds: ['docs'], found: 0, you: 'approved' },
  { n: 26, title: 'Words for the start page', by: 'jonas', lines: 6, kinds: ['text'], found: 0, you: 'approved' },
  { n: 25, title: 'Test two gardens in one place', by: 'ravi', lines: 44, kinds: ['tests'], found: 0, you: 'approved' },
  { n: 24, title: 'Spelling in the mail', by: 'noor', lines: 3, kinds: ['text'], found: 0, you: 'approved' },
];
const KINDS = { docs: 'Documentation', tests: 'Tests', text: 'Texts and translations', style: 'Styles', code: 'Code' };
