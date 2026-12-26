// The played plugin Garden notes: tools and words for agents, and nothing on the screen.

export const about = {
  id: 'garden-notes', name: 'Garden notes', description: 'Lets your agents keep notes about your project, and find them again.', version: '1.0', api: 1,
  permissions: ['agents:tools', 'agents:words'], code: 'main.js',
  agent: {
    tools: [
      { name: 'find', title: 'Find a note', description: 'Gives the notes about this project that have a word in them, or all of them. Use it before you change something that was decided earlier.', onlyReads: true, input: [{ name: 'word', about: 'Only notes with this word.', type: 'text', isOptional: true }] },
      { name: 'add', title: 'Add a note', description: 'Keeps a note about this project. Use it when the user decides something that is not in the files.', input: [{ name: 'text', about: 'One sentence.', type: 'text' }] },
    ],
    skills: [{ id: 'planting', name: 'Planting plan', when: 'Read this before you make or change a planting plan.', file: 'skills/planting.md' }],
    prompts: [{ id: 'week', name: 'What to do this week', text: 'Look at the planting plan and the notes, and tell me what to do in the garden this week.' }],
  },
};

export const planting = `# Planting plan

1. Look at the notes first.
2. Tall plants go to the north, so that they take no light from the others.
3. Say for each bed what was there last year.
`;

export const code = `const notes = async () => (await puffin.call('puffin', 'kept', { key: 'notes' })).value.value ?? [];
puffin.on('find', async ({ input: { word } }) => (await notes()).filter((one) => !word || one.includes(word)).join('\\n') || 'There are no such notes.');
puffin.on('add', async ({ input: { text } }) => {
  await puffin.call('puffin', 'keep', { key: 'notes', value: [...(await notes()), text] });
  return 'It is kept.';
});
`;
