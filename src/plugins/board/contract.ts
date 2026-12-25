import { contract } from '../../plugin-api/index.ts';
import { Manifest } from '../../protocol/index.ts';

export const manifest = Manifest.parse({
  id: 'board', name: 'Board', description: 'Shows the tasks of your teams in columns.', version: '1', api: 1, permissions: [],
  categories: [{ id: 'board', name: 'Board', icon: 'view_kanban', order: 40 }],
  tabs: [{ id: 'board', name: 'Board', icon: 'view_kanban' }],
  commands: [{ id: 'open', name: 'Open the board', icon: 'view_kanban', also: 'tasks team kanban plan build check finish' }],
});

/** It only draws what every window knows already. */
export const board = contract({ calls: {}, topics: {} });
