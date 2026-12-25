import { lstat } from 'node:fs/promises';
import { join } from 'node:path';
import type { EnginePlugin, Host, ToolTurn } from '../../plugin-api/index.ts';
import type { Did, Place, PageWork } from '../../protocol/index.ts';
import { browser, manifest } from './contract.ts';
import { BrowserTools } from './tools.ts';
import { matching } from './where.ts';

export const browserPlugin: EnginePlugin<typeof browser> = {
  manifest,
  contract: browser,
  start: (host) => {
    const { calls, ...half } = agentsHalf(host);
    return {
      ...half,
      calls: {
        ...calls,
        whose: async ({ port }) => ({ listens: await host.listener(port) }),
        whereIs: async ({ projectId, chatId, file }) => ({ found: await whereIs(host, projectId, chatId, file) }),
      },
    };
  },
};

/** What is for agents. The played plugin has it too. */
export function agentsHalf(host: Host) {
  const tools = new BrowserTools(host);
  return {
    calls: {
      sites: ({ projectId }: { projectId: string }) => ({ sites: tools.sites(projectId) }),
      forgetSite: ({ projectId, site }: { projectId: string; site: string }) => (tools.forgetSite(projectId, site), {}),
      did: ({ id, did }: { id: string; did: Did }) => (tools.did(id, did), {}),
    },
    topics: { work: (_: object, send: (work: PageWork) => void) => tools.follow(send) },
    tools: (chatId: string, turn: ToolTurn) => tools.toolsFor(chatId, turn),
    stop: () => tools.leave(),
  };
}

/** Only by the names that git has there, so what the page says never leads to a file outside the project. */
async function whereIs(host: Host, projectId: string, chatId: string | null, file: string) {
  const chat = chatId === null ? undefined : host.chats.get(chatId);
  const places = chat
    ? chat.repositories.map(({ repositoryId, worktree }): Place => (worktree ? { kind: 'copy', chatId: chat.id, repositoryId } : { kind: 'own', repositoryId }))
    : (host.project(projectId)?.repositories ?? []).map(({ repositoryId }): Place => ({ kind: 'own', repositoryId }));
  const all: { repositoryId: string; path: string; folder: string }[] = [];
  for (const place of places) {
    const folder = await host.folderOf(place).then((one) => one.folder, () => null);
    if (folder === null) continue; // Not trusted, or its copy is not there now. Then there is no file to name.
    const names = await host.git(folder, ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { isUtf8: true }).catch(() => ''); // Without git there is nothing to look in.
    for (const path of names.split('\0')) if (path) all.push({ repositoryId: place.repositoryId, path, folder });
  }
  const found = matching(all, file);
  // Not one that was deleted, and not a link.
  if (!found || !(await lstat(join(found.folder, found.path)).then((one) => one.isFile(), () => false))) return null;
  return { repositoryId: found.repositoryId, path: found.path };
}
