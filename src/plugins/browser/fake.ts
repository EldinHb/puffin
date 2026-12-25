import type { EnginePlugin, Host } from '../../plugin-api/index.ts';
import { agentsHalf } from './engine.ts';
import { browser, manifest, type Listens } from './contract.ts';

/** Nothing really listens, but for a server that a test started: 3000 is the first folder of the user, 5432 a database, and the rest is nobody. */
const played = (host: Host, port: number): Listens | null => {
  const [first] = host.repositories();
  if (port === 3000 || port === Number(process.env.PUFFIN_TEST_OWN)) return { program: 'node', place: first ? { kind: 'own', repositoryId: first.id } : null };
  return port === 5432 ? { program: 'postgres', place: null } : null;
};

export const fakeBrowser = (): EnginePlugin<typeof browser> => ({
  manifest,
  contract: browser,
  start: (host) => {
    const { calls, ...half } = agentsHalf({ ...host, listener: (port) => Promise.resolve(played(host, port)) });
    return { ...half, calls: { ...calls, whose: ({ port }) => ({ listens: played(host, port) }), whereIs: ({ file }) => ({ found: file.endsWith('plants.ts') && host.repositories()[0] ? { repositoryId: host.repositories()[0]!.id, path: 'src/plants.ts' } : null }) } };
  },
});
