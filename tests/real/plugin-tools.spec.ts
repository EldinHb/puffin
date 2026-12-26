import { expect } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { StepItem } from '../../src/protocol/index.ts';
import { about, code, planting } from '../../src/plugins/garden-notes/files.ts';
import { test, type RealApp } from './app.ts';
import { tool as antigravityTool } from './scripted-antigravity.ts';
import { tool as codexTool } from './scripted-codex.ts';
import type { Asked, Call } from './scripted-model.ts';

// The real agents with a scripted model and a plugin from a folder: that they get its tools and instructions, that
// only Puffin asks, once, and that the answers get to the model.

type Script = (asked: Asked) => Call[] | string;
const agents = [
  { name: 'claude', call: (name: string, input: object): Call => ({ name: `mcp__puffin__${name}`, input: { ...input } }), open: (real: RealApp, script: Script) => real.openScripted(script) },
  { name: 'codex', call: (name: string, input: object) => codexTool('puffin', name, input), open: (real: RealApp, script: Script) => real.openCodex(script) },
  { name: 'antigravity', call: (name: string, input: object) => antigravityTool('puffin', name, input), open: (real: RealApp, script: Script) => real.openAntigravity(script) },
] as const;

for (const { name, call, open } of agents) {
  for (const mode of [undefined, 'plan']) {
    const title = `${name}: it uses the tools of a plugin in the mode ${mode ?? 'of a new chat'}, and only Puffin asks`;
    const uses = async (real: RealApp) => {
      real.modeId = mode;
      const calls: [string, object][] = [['plugin_skill', { skill: 'garden-notes/planting' }], ['plugin_garden_notes_add', { text: 'Roses by the gate' }], ['plugin_garden_notes_add', { text: 'Beans in the north' }], ['plugin_garden_notes_find', { word: 'Roses' }]];
      const { requests } = await open(real, ({ results }) => (calls[results] ? [call(...calls[results])] : 'Ready.'));
      const source = join(real.home, 'garden-notes');
      for (const [path, text] of [['plugin.json', JSON.stringify(about)], ['main.js', code], ['skills/planting.md', planting]] as const) {
        mkdirSync(dirname(join(source, path)), { recursive: true });
        writeFileSync(join(source, path), text);
      }
      const { proposal } = await real.ask('lookAtPlugin', { from: source });
      await real.ask('installPlugin', { proposalId: proposal.id });
      await real.start('Go.');
      const asked = await real.answerAll(true);
      await real.until('Done');
      expect(asked.map(({ title }) => title)).toEqual(mode ? [] : ['Add a note (Garden notes)']);
      const steps = real.chat.items.filter((item): item is StepItem => item.kind === 'step' && item.title !== 'Make a copy to work in');
      const added = `Add a note (Garden notes): ${mode ? 'failed' : 'done'}`;
      expect(steps.map(({ title, state }) => `${title}: ${state}`)).toEqual(['Read the instructions “Planting plan” of Garden notes: done', added, added, 'Find a note (Garden notes): done']);
      expect(steps[3]!.output).toBe(mode ? 'There are no such notes.' : 'Roses by the gate');
      const last = requests.at(-1)!;
      expect(last).toContain('Tall plants go to the north');
      expect(last).toContain(mode ? 'You are planning' : 'It is kept.');
      expect(last).toContain('It is not from the user');
    };
    // Each agent has a fixture of its own, which skips the test when it is not installed.
    if (name === 'claude') test(title, ({ real }) => uses(real));
    else if (name === 'codex') test(title, ({ codex }) => uses(codex));
    else test(title, ({ antigravity }) => uses(antigravity));
  }
}
