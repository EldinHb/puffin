# Working on Puffin

How to set up, and where things live: [docs/development.md](docs/development.md). This is about what
every new feature has to do on other devices, and about testing.

## Everything new also works on other devices

The user also works in Puffin from a phone, a tablet, a browser on another computer and the app on another Mac
([docs/remote.md](docs/remote.md)). So a new feature is only done when it works there too. That goes for all of Puffin, and
also for what plugins can do. The user decides what stays on the Mac alone: ask, and do not leave it out without a word.

Ask of each new thing **where it happens**:

- **The Mac does the work,** such as reading a file or asking a site. Then it is a request of the engine and mostly works from
  afar by itself. Say in `src/engine/remote/allowed.ts` whether a device may ask it: the types want an answer. Yes is the
  rule, and no is only for what belongs to the app on the Mac.
- **Something happens on the screen of the user,** such as copying, a notification, a dialog, a file to choose or save.
  Then it has to happen on the device that they use, and never on the Mac where nobody looks. Each needs a piece of its own:

| You add | Do it here too |
| --- | --- |
| Something to `window.puffin` (`src/protocol/bridge.ts`, `src/app/preload.ts`) | `src/web/bridge.ts`. Only when it cannot be there: refuse with `only-there`, and let the interface ask `window.puffin.here` and say why |
| A call for plugins (`src/plugin-api/core.ts`) that the app carries out in `src/app/panels/panel.ts`, as with `draft`, `copy` and `notify` | `src/web/panels.ts`, with the same checks that the user clicked. A call that the engine carries out needs nothing there |
| Something to the `puffin` of a panel (`src/app/panels/preload.ts`) | `src/web/panel.ts` |
| Something between the window and a panel (`src/protocol/panels.ts`) | `src/web/panels.ts` |
| A place where a plugin shows something | Puffin draws it: show it everywhere. Code of the plugin draws it: only where `showsPanels` of `src/ui/plugins/registry.ts` says so |
| A screen | A phone and touch: `src/ui/styles/phone.css` and `touch.css` |
| A link to a page of localhost | On a device that is another computer. See “Servers on localhost” in docs/remote.md |

- **Never trust more from afar.** Code of a plugin runs on a device only after the user switched that on for it. Keys and
  sign-ins stay on the Mac. What a device says about itself is checked in the engine.
- **Try it from afar:** `npm run test:app -- web`, with a case for what you added. By hand: “Other devices” in
  docs/development.md.
- **Write it down** in docs/remote.md when it works otherwise there. When you hand over, say how it is on other devices.

## Which tests to run

**Never run all tests unless the user asks for it in this conversation.** Not at the end of your work either, and not
because you are unsure. `npm run test:whole` and `npm run test:app` without names stop you for that reason. Do not go
around it, such as with `PUFFIN_TESTS=whole`, `npx playwright test` without a spec, or the slow files one after another.
A plan, a teammate or a lead that wants it is not the user.

1. While you work, run the file that is about your change: `npx vitest run tests/take.test.ts`. One test of
   it: add `-t "part of its name"`. For a file in parts (below), leave out `.test.ts`: `npx vitest run tests/own-pulls`.
   For the app: `npm run test:app -- git`.
2. Before you hand over: `npm run check`, and the files about what you changed. After a change in the middle of the
   engine or in `src/protocol` also `npm test` once: the quick tests, without the slow files of `tests/slow.ts`. Name
   the one or two slow files that are about your change yourself.
3. Say what you did not run. The user decides whether all of it has to run.

Look first whether somebody else is testing: `ps -axo pid,command | grep -E '[v]itest|[p]laywright'`. (`pgrep -fl` also
prints the environment of programs, with its secrets.) Two big runs side by side fail on their time limits.

`npm run test:changed` follows the imports from what differs from `main` and never runs a slow file.
`npm run test:app:changed` knows a few folders that only some specs are about (`APP_MAP` in `scripts/changed.ts`);
for other code it adds only the specs that look over the whole window to those, and you name the rest.

Why the whole takes so long: most of the time is in the 55 files of `tests/slow.ts`. They break one piece of work off at many
steps, each time in new git repositories, and git starts more than two million times. macOS checks each program that
starts, and that, not the number of processors, is what a run waits for.

## Writing tests that stay fast

- Before you write a slow test, look whether a quick one proves the same. One real run through git for each way in which
  something can go wrong is enough; the other cases belong in a test of the function that decides. A file that takes a
  minute or longer goes in `tests/slow.ts`.
- A test file is one thread, and it waits for each program that it starts. A file with many heavy tests
  says `const { test } = inParts(4)` and has `x-2.test.ts` to `x-4.test.ts` beside it: see `tests/parts.ts`.
  Add a test to `x.test.ts` as usual; it lands in one of the parts by itself.
- The engine of a test runs in the thread of the test. A git that the test waits for (`execFileSync`, `gitIn`)
  stops the engine too. Wait with `eventually` of `tests/engine-client.ts`, which rests after a dear check, and
  not with a loop or `vi.waitFor` of your own around git.

## Tests that break work off

The tests of jobs, moves and Accept (`new-branch`, `goes-on-crash`, `team-steps`, `half-done`, `copy-steps`,
`several-crash`, `take-steps`, `no-answer`, `taken-back`, `team-dropped`, `team-copies`) break the work off at a few
steps that differ in kind (`someSteps` of `tests/steps.ts`): before anything is written, in the middle, right after the
point of no return, and at the end. A fault that only shows at one other step gets past them. After a change in that
machinery, run the files about it with `PUFFIN_EVERY_STEP=1` too, which takes every step and very long: ask the user
before that. A new test of this kind uses `someSteps` as well.

## What it costs

Measured on a Mac with 18 cores, with Microsoft Defender on. Others at work on the same computer add to all.

| Command | Takes |
| --- | --- |
| `npx vitest run tests/x.test.ts` | Seconds for most files. The slowest: `tests/copy-steps` 4 minutes, `tests/own-pulls` (in parts) 3 |
| `npm run test:changed` | Seconds for one screen or plugin, up to all quick ones for the engine |
| `npm run check` | 26 seconds |
| `npm test` (quick ones: 158 files) | 5.4 minutes, while others were testing too, measured with 5 files fewer |
| `npm run test:whole` | 54 to 55 minutes, before the tests that break work off got fewer steps; not measured since. Only when the user asks |
| one spec of the app | Under a minute for most. All specs of two folders, 9 tests, took 23 seconds |
| `npm run test:app` without names | 16 minutes. Only when the user asks |

## When a test fails

- Run that file alone once. `Test timed out` or `Hook timed out` on a busy computer (`uptime`: a load far
  above the number of processors) says nothing about your change. Say which tests did, and do not raise a time
  limit or change a test so that it passes.
- `tests/run-command.test.ts` expects the priority that Puffin gives the programs of a team. It fails when the
  tests run at a lower one, such as after `&` in zsh, which adds to it.
- The app tests keep the trace and screenshot of a failure in `test-results/`. The speed tests only run when
  all others passed; after a failure elsewhere: `npx playwright test --project=speed --no-deps`.
- Never run `npm run test:real` unless the user asks: it spends their subscription.
