import { boardPlugin } from './board/engine.ts';
import { fakeBrowser } from './browser/fake.ts';
import { FakeFiles } from './fake-files.ts';
import { fakeFiles } from './files/fake.ts';
import { fakeGit, type OnOthers } from './git/fake.ts';
import { ledger } from './ledger/engine.ts';
import { fakeSchedules } from './schedules/fake.ts';
import { fakeSearch } from './search/fake.ts';
import { fakeTerminal } from './terminal/fake.ts';

/** What plays the built-in plugins with the fake agent. `pace` is the time of one step, in milliseconds. `onOthers` hears why the played GitHub refused something of a chat. */
export function fakePlugins(pace = 15, onOthers?: OnOthers) {
  const files = new FakeFiles();
  return [fakeFiles(files, pace), fakeSearch(files, pace), fakeGit(pace, onOthers), fakeTerminal(), boardPlugin, fakeSchedules(), fakeBrowser(), ledger];
}
