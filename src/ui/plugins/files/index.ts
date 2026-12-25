import type { WindowPlugin } from '../../../plugin-api/index.ts';
import { focusInside } from '../../lib/focus.ts';
import { activeTab } from '../../panes/workspace.ts';
import { onKept } from '../kept.ts';
import { whereNow } from '../where.ts';
import { isUnsaved } from './draft.ts';
import { FileList } from './FileList.tsx';
import { FILE, link, nameOf, openFile, readFile } from './files.ts';
import { FileTab, isFileThere, openFiles } from './FileTab.tsx';

export const filesWindow: WindowPlugin = {
  id: 'files',
  sidebars: { files: FileList },
  tabs: {
    file: {
      title: (about) => nameOf(readFile(about)?.path ?? ''),
      exists: isFileThere,
      mark: (about) => (isUnsaved(about) ? 'Not saved' : null),
      subscribe: onKept,
      closed: (about) => (isUnsaved(about) ? `You closed ${nameOf(readFile(about)!.path)} without saving it.` : null),
      View: FileTab,
    },
  },
  commands: () => {
    const { kind, about } = activeTab();
    const file = kind === FILE && about ? openFiles.get(about) : undefined;
    return { save: { run: () => file?.save(), cannot: !file ? 'No file is open here.' : file.canSave ? null : 'There is nothing to save here.' } };
  },
  async find(text) {
    const { places } = whereNow();
    const all = await Promise.all(places.map((place) => link.call('find', { place, text }).then(({ paths }) => paths.map((path) => ({ place, path })))));
    return all.flat().map(({ place, path }) => ({ id: `${JSON.stringify(place)} ${path}`, title: nameOf(path), sub: path.slice(0, -nameOf(path).length - 1), icon: 'draft', kind: 'File', run: () => focusInside(openFile(place, path).id) }));
  },
};
