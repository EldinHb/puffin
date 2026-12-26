import { expect, test } from 'vitest';
import { Places } from '../src/engine/places.ts';

// Who asks for a program when too many run already, waits. Nothing that hangs or gives up may keep a place.

const soon = () => new Promise((done) => setTimeout(done, 20));

test('who waits gets the place of the one that leaves, in turn, and a place is given back once', async () => {
  const places = new Places(1);
  const leave = await places.take();
  const came: string[] = [];
  const [one, two] = ['one', 'two'].map(async (name) => {
    const next = await places.take();
    came.push(name);
    return next;
  });
  await soon();
  expect(came).toEqual([]);
  leave();
  leave();
  (await one!)();
  (await two!)();
  expect(came).toEqual(['one', 'two']);
  (await places.take())();
});

test('who stops, or whose time is over, waits no longer and takes no place', async () => {
  const places = new Places(1);
  const leave = await places.take();
  const stop = new AbortController();
  const stopped = places.take({ signal: stop.signal });
  const late = places.take({ timeout: 10 });
  const there = places.take();
  stop.abort();
  await expect(stopped).rejects.toThrow('stopped while it waited');
  await expect(late).rejects.toThrow('its time was over');
  await expect(places.take({ signal: stop.signal })).rejects.toThrow('stopped while it waited');
  leave();
  (await there)();
  (await places.take())();
});

test('one that never ends gives its place away, and it counts once when it ends after all', async () => {
  const places = new Places(1, 30);
  const hanging = await places.take();
  const next = await places.take();
  hanging();
  let isIn = false;
  const last = places.take().then((leave) => {
    isIn = true;
    return leave;
  });
  await Promise.resolve();
  expect(isIn).toBe(false);
  next();
  (await last)();
});
