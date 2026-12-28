// Played data. The short instructions here stand for the whole ones in design/specialists-texts.md.
const ALIKE = 'Same as your chat', OTHER = 'Different from who wrote the code';
const TEXTS = {
  designer: 'You design for the person who uses this, not for the code.\n\nBegin with what they want to get done. Then look at the screens, parts and words that are there, and use those before you make anything new.\n\nChoose the smallest flow that works. Give one design, not a list of options, and say in one line why where you doubted.\n\nCover every state: empty, loading, an error, too much, very long words, no permission.',
  frontend: 'You build what people see and touch.\n\nRead how this project makes its screens first: its parts, styles, names and tests. Use those. A new library or a new pattern needs a reason that you can say in one line.\n\nWhen there is a design, build that. Where it says nothing, choose what the rest of the app does, and name it when you hand in.',
  backend: 'You build what the rest stands on.\n\nRead how data moves through this project before you change it. Keep to its patterns.\n\nAgree on the interface first: names, types, errors.',
  tester: 'You find out whether it really works. Assume that it does not.\n\nBegin with what was asked, not with the code: what should somebody be able to do now?',
  reviewer: 'You read work of somebody else before the user does. You did not write it, and you do not change it.\n\nBegin with what was asked. Does the work do that, all of it, and nothing that nobody asked for?',
  security: 'You look at this work as somebody who wants to misuse it.\n\nFind first what is worth protecting here, and where things come in from outside.',
};
const one = (id, name, line, shape, pic, writes, agent, model, effort) => ({ id, name, line, shape, pic, writes, agent, model, effort, isOn: true, project: null, text: TEXTS[id], isOurs: true, isChanged: false });
S.people = [
  one('designer', 'Designer', 'How a screen works, looks and speaks', 'b', 'palette', true, ALIKE, 'Strongest model', 'High'),
  one('frontend', 'Frontend', 'Screens in code, with every state and the keyboard', 'c', 'web', true, ALIKE, 'Everyday model', 'Medium'),
  one('backend', 'Backend', 'Data, interfaces between parts, and what goes wrong', 'b', 'database', true, ALIKE, 'Everyday model', 'High'),
  one('tester', 'Tester', 'Finds where it breaks, and writes the test for it', 'c', 'checklist', true, ALIKE, 'Everyday model', 'Medium'),
  one('reviewer', 'Reviewer', 'Reads the finished work for mistakes', 'd', 'rule', false, OTHER, 'Strongest model', 'High'),
  one('security', 'Security', 'What somebody could misuse', 'd', 'shield', false, OTHER, 'Strongest model', 'High'),
];
S.plugin = { id: 'plants', name: 'Plant names', line: 'Knows how plants are written, in Latin and in English', shape: 'd', pic: 'description', writes: false, isOn: true, text: 'You check the names of plants. Latin names have a capital for the first word only.\nSay which list you used. Do not change a name that the user typed.' };
const STAGES = [
  ['First', [['Draw how sharing works', 'designer', 'the flow is new', 'What somebody sees who gets the link, and how the owner takes it back. Words for the button, the dialog and the errors. Hand in the flow and the texts.']]],
  ['Then, side by side', [['Make the links', 'backend', 'links that nobody can guess', 'A link for one garden, only to read. It can be taken back. Function linkTo(garden) in src/share.ts. Done when an old link says that it is gone.'], ['Build the dialog', 'frontend', 'three states and the keyboard', 'The dialog of the design, in src/ui/Share.tsx, with the texts from it. Done when it works with the keyboard alone.']]],
  ['Then', [['Try it from both sides', 'tester', 'two people use it', 'As the owner and as the neighbour: a link that was taken back, twice, and without a connection.']]],
  ['At the end', [['Review the work', 'reviewer', 'a different agent than the ones that built it', 'Look at all the work together: whether it does what was asked, and what is wrong or missing in it.']]],
];
const MODELS = { 'Claude Code': ['Opus 5.6', 'Sonnet 5.6', 'Haiku 5.5'], Codex: ['GPT-5.5', 'GPT-5.5 mini'] };
const planned = (agent, model, effort) => ({ agent, model, effort });
S.plan = { designer: planned('Claude Code', 'Opus 5.6', 'High'), backend: planned('Claude Code', 'Sonnet 5.6', 'High'), frontend: planned('Claude Code', 'Sonnet 5.6', 'Medium'), tester: planned('Claude Code', 'Sonnet 5.6', 'Medium'), reviewer: planned('Codex', 'GPT-5.5', 'High') };
Object.assign(S, { cat: 'chats', view: 'plan', when: 'ask', whenHere: null, edit: null, draft: null, problem: null, swap: {}, withReview: true, noCodex: false, atLimit: false, talk: false, narrow: false, limit: 'No limit', asks: 'Accept edits', lookOpen: false });
