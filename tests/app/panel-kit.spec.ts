import { readFileSync, writeFileSync } from 'node:fs';
import { expect, openPlayed, test, type Box } from './panel-box.ts';
import { pause } from './browsing.ts';

// The kit: a panel looks like the window that it is in, now and after a change of it.

const css = (box: Box, id: string, selector: string, name: string) => box.inside(id, `getComputedStyle(document.querySelector('${selector}')).getPropertyValue('${name}')`);
const inWindow = (box: Box, name: string) => box.web.window.evaluate((name) => getComputedStyle(document.documentElement).getPropertyValue(name), name);

test('a panel has the tokens, fonts and icons of the window, and follows it live', async ({ web, box }) => {
  const id = 'app-size';
  const panelId = await openPlayed(box, id, 'size.html');
  for (const token of ['--primary', '--pane', '--r-l', '--font', '--spring']) expect([token, await css(box, id, 'html', token)]).toEqual([token, await inWindow(box, token)]);
  await expect.poll(() => box.inside(id, `[...document.fonts].filter((one) => one.status === 'loaded').map((one) => one.family.replaceAll('"', ''))`)).toContain('Google Sans Flex');
  expect(await box.inside(id, `document.querySelector('p-icon path')?.getAttribute('d')?.length > 20`)).toBe(true);

  // All that the kit uses is there, and nothing else that is on the page of the window.
  const used = [...new Set([...readFileSync('src/app/panels/kit/kit.css', 'utf8').matchAll(/var\((--[a-z0-9-]+)/g)].map(([, name]) => name!))];
  expect(used.length).toBeGreaterThan(30);
  const lacks = await box.inside(id, `${JSON.stringify(used)}.filter((one) => !getComputedStyle(document.documentElement).getPropertyValue(one))`);
  expect(lacks).toEqual([]);
  await web.window.evaluate(() => document.documentElement.style.setProperty('--of-the-user', 'secret'));

  // Another mode and another theme, with a font of its own, reach it while it is open.
  const { proposal } = await box.engine('lookAtPlugin', { from: 'https://example.com/moss' });
  await box.engine('installPlugin', { proposalId: proposal.id });
  await web.window.keyboard.press('Meta+k');
  await web.window.keyboard.type('appearance');
  await web.window.keyboard.press('Enter');
  const before = await css(box, id, 'html', '--primary');
  await web.window.locator('.theme').filter({ hasText: 'Moss' }).click();
  await expect.poll(() => css(box, id, 'html', '--r-l')).toBe('10px');
  expect(await css(box, id, 'html', '--primary')).not.toBe(before);
  expect(await inWindow(box, '--of-the-user')).toBe('secret');
  expect(await css(box, id, 'html', '--of-the-user')).toBe('');
  await expect.poll(() => box.inside(id, `[...document.fonts].some((one) => one.family.replaceAll('"', '') === 'Moss Slab' && one.status === 'loaded')`)).toBe(true);
  for (const mode of ['Dark', 'Light']) {
    await web.window.getByRole('button', { name: mode, exact: true }).click();
    await expect.poll(() => css(box, id, 'html', 'color-scheme')).toBe(mode.toLowerCase());
    expect(await css(box, id, 'html', '--pane')).toBe(await inWindow(box, '--pane'));
    if (process.env.PUFFIN_SHOTS) {
      await pause(300);
      const { picture } = await box.ask('still', { panelId });
      writeFileSync(`${process.env.PUFFIN_SHOTS}/kit-${mode}.jpg`, Buffer.from(picture!.split(',')[1]!, 'base64'));
      await box.inside(id, `document.querySelector('[value=time]').click()`);
      await pause(300);
      writeFileSync(`${process.env.PUFFIN_SHOTS}/kit-${mode}-line.jpg`, Buffer.from((await box.ask('still', { panelId })).picture!.split(',')[1]!, 'base64'));
      await box.inside(id, `document.querySelector('[value=files]').click()`);
    }
  }
});

test('tabs and lists go by the arrow keys, and a chart says its numbers in words too', async ({ box }) => {
  const id = 'app-size';
  await openPlayed(box, id, 'size.html');
  expect(await box.inside(id, `[...document.querySelectorAll('p-chart dt')].map((one) => one.textContent + ' ' + one.nextSibling.nextSibling.textContent)`)).toEqual(['editor.js 212 kB', 'app.js 104 kB', 'fonts.woff2 71 kB', 'styles.css 24.6 kB']);
  await box.click(id);
  await box.inside(id, `document.querySelector('p-tabs button').focus(); 0`);
  await box.press(id, 'Right');
  await expect.poll(() => box.inside(id, `document.querySelector('p-tabs').value + ' ' + document.activeElement.value`)).toBe('time time');
  expect(await box.inside(id, `document.querySelector('p-chart table').innerText.split('\\n').length`)).toBeGreaterThan(3);
  // What cannot be a number is left out, and all kinds of numbers stay in the picture.
  const drawn = await box.inside(id, `(() => {
    const chart = document.querySelector('p-chart');
    return [[-5, 5], [0, 0], [1e9, 1], [0.001, 0.002], [7]].map((all) => {
      chart.data = [...all.map((value, at) => ({ name: 'n' + at, value })), { name: 'x', value: NaN }, null];
      const box = chart.querySelector('.line').getBBox();
      return !/NaN|Infinity/.test(chart.innerHTML) && box.y >= 0 && box.y + box.height <= 180 && chart.data.length === all.length;
    });
  })()`);
  expect(drawn).toEqual([true, true, true, true, true]);
  // Pieces in a box of their own keep the space between them, also cards in a list, and the style of the plugin wins.
  expect(await box.inside(id, `(() => {
    const spaces = (html) => {
      const all = document.createElement('div');
      all.innerHTML = html;
      document.body.append(all);
      const pieces = [...all.querySelectorAll('.one')].map((one) => one.getBoundingClientRect());
      all.remove();
      return Math.round(pieces[1].top - pieces[0].bottom);
    };
    return [
      spaces('<h2 class="one">A</h2><p-list class="one"><button>B</button></p-list>'),
      spaces('<section><p-list><p-card class="one">A</p-card><p-card class="one">B</p-card></p-list></section>'),
      spaces('<style>.own { gap: 3px }</style><div class="own"><p-card class="one">A</p-card><p-card class="one">B</p-card></div>'),
    ];
  })()`)).toEqual([12, 12, 3]);
  // A bar can be chosen, when the plugin wants that.
  expect(await box.inside(id, `(() => {
    const chart = document.querySelector('p-chart'), said = [];
    chart.removeAttribute('kind');
    chart.data = [{ name: 'Mon', value: 1 }, { name: 'Tue', value: 2 }];
    const before = chart.querySelectorAll('button').length;
    chart.setAttribute('chooses', '');
    chart.addEventListener('choose', ({ detail }) => said.push(detail));
    chart.querySelectorAll('button')[1].click();
    return [before, ...said, ...[...chart.querySelectorAll('button')].map((one) => one.textContent + one.getAttribute('aria-pressed'))].join();
  })()`)).toBe('0,1,Monfalse,Tuetrue');
  expect(await box.inside(id, `(() => { const row = document.createElement('p-row'); row.innerHTML = '<p-card>a</p-card><p-card>b<br>c<br>d</p-card>'; document.body.append(row); return new Set([...row.children].map((one) => one.offsetHeight)).size; })()`)).toBe(1);
  await box.inside(id, `document.querySelector('p-chart').data = []; 0`);
  expect(await box.inside(id, `document.querySelector('p-chart').textContent`)).toBe('Nothing to show yet.');
  const list = await box.inside(id, `(() => { const one = document.createElement('p-list'); one.innerHTML = '<button>a</button><button>b</button>'; document.body.append(one); one.firstChild.focus(); one.firstChild.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })); return document.activeElement.textContent; })()`);
  expect(list).toBe('b');
});
