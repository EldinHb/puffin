import { expect } from '@playwright/test';
import { spawn } from 'node:child_process';
import type { StepItem } from '../../src/protocol/index.ts';
import { test, type RealApp } from './app.ts';
import { tool as antigravityTool } from './scripted-antigravity.ts';
import { tool as codexTool } from './scripted-codex.ts';
import type { Asked, Call } from './scripted-model.ts';

// The real agents with a scripted model and the browser of the app: that their tools are there, that only
// Puffin asks, and that what they see gets to the model. agent-browser.spec.ts has what the browser itself does.

const PAGE = `<title>Garden</title><button style="width:200px;height:80px" onclick="this.textContent = 'Grown'">Grow</button>`;

/** A server that runs in this folder. */
async function serve(folder: string) {
  const program = spawn(process.execPath, ['-e', `const server = require('http').createServer((_, answer) => answer.writeHead(200, { 'content-type': 'text/html' }).end(${JSON.stringify(PAGE)})); server.listen(0, '127.0.0.1', () => process.stdout.write(String(server.address().port)));`], { cwd: folder });
  const port = await new Promise<string>((resolve) => program.stdout.once('data', (data: Buffer) => resolve(data.toString().trim())));
  return { address: `http://localhost:${port}/`, stop: () => program.kill() };
}

type Script = (asked: Asked) => Call[] | string;
const agents = [
  { name: 'claude', call: (name: string, input: object): Call => ({ name: `mcp__puffin__${name}`, input: { ...input } }), open: (real: RealApp, script: Script) => real.openScripted(script) },
  { name: 'codex', call: (name: string, input: object) => codexTool('puffin', name, input), open: (real: RealApp, script: Script) => real.openCodex(script) },
  { name: 'antigravity', call: (name: string, input: object) => antigravityTool('puffin', name, input), open: (real: RealApp, script: Script) => real.openAntigravity(script) },
] as const;

for (const { name, call, open } of agents) {
  for (const mode of [undefined, 'plan']) {
    const title = `${name}: it uses the browser in the mode ${mode ?? 'of a new chat'}, and only Puffin asks`;
    const uses = async (real: RealApp) => {
      real.modeId = mode;
      let [own, other] = ['', ''];
      let from = 0;
      const { requests } = await open(real, ({ results, text }) => {
        if (!own) return ((from = results), 'Ready.');
        const number = Number(/\[(\d+)\] button \\+"Grow/.exec(text)?.[1] ?? 1);
        // Claude counts the results of the whole chat, and the others those of this turn. There are none before.
        const calls: [string, object][] = [['browser_open', { address: own }], ['browser_click', { number }], ['browser_picture', {}], ['browser_script', { code: 'const beds = 6;\nbeds * 7 + document.title' }], ['browser_styles', { selector: 'button' }], ['browser_open', { address: other }]];
        const next = calls[results - from];
        return next ? [call(...next)] : 'Ready.';
      });
      await real.start('Go.');
      await real.until('Done');
      const [mine, theirs] = [await serve(real.place), await serve(real.home)];
      try {
        [own, other] = [mine.address, theirs.address];
        await real.ask('sendMessage', { chatId: real.chatId, text: 'Go on.' });
        await expect.poll(() => real.chat.turns.length).toBe(2);
        const asked = await real.answerAll(false);
        await real.until('Done');
        expect(asked.map(({ title }) => title)).toEqual([`Use ${new URL(other).host} in the browser`]);
        expect(asked[0]!.reason).toContain('not one that runs the code of this chat');
        const steps = real.chat.items.filter((item): item is StepItem => item.kind === 'step' && item.turnId === real.turn.id);
        expect(steps.map(({ title, state }) => `${title}: ${state}`)).toEqual(['Open a page: done', `Click on the page: ${mode ? 'failed' : 'done'}`, 'Look at the page: done', `Run a script in the page: ${mode ? 'failed' : 'done'}`, 'Look at the styles of an element: done', 'Open a page: failed']);
        expect(steps[3]).toMatchObject({ detail: 'const beds = 6;\nbeds * 7 + document.title', output: mode ? expect.stringContaining('You are planning') : 'From Puffin: scripts can also read the cookies that all servers on this computer share.\n\n"42Garden"' });
        const last = requests.at(-1)!;
        expect(last).toContain(mode ? 'You are planning, so you can only look at pages' : 'Grown');
        expect(last).toMatch(/Box: 200 x 80/);
        expect(last).toContain('The user did not allow');
        expect(last).toMatch(/\/9j\/[\w+/]{1000}/); // A picture as JPEG.
      } finally {
        mine.stop();
        theirs.stop();
      }
    };
    // Each agent has a fixture of its own, which skips the test when it is not installed.
    if (name === 'claude') test(title, ({ real }) => uses(real));
    else if (name === 'codex') test(title, ({ codex }) => uses(codex));
    else test(title, ({ antigravity }) => uses(antigravity));
  }
}
