import { z } from 'zod';
import { accountFaults, ClientId, FillValue, isKnownApp, mayBePlain, PluginOrigin, ProblemError, stampOf, ToolChoice, type Account, type Manifest } from '../protocol/index.ts';
import type { Chosen } from './sign-in.ts';
import type { Store } from './store.ts';

// What only the user chooses for plugins from outside: whether agents ask before they use a tool, and what they filled in for
// an account. It is not with what a plugin keeps, so no plugin can read or write it, and it belongs to where the plugin came from.

const NAME = 'plugin-choices';
const Kept = z.object({
  origin: PluginOrigin,
  tools: z.record(z.string(), z.object({ choice: ToolChoice, /** What it was chosen for. */ stamp: z.string() })),
  accounts: z.record(z.string(), z.object({ filled: z.record(z.string(), z.string()), isPlain: z.boolean() })),
});
type Kept = z.infer<typeof Kept>;

/** With an update these go back: they were for what the tool could do then. The others only make it ask more. */
const GOES_BACK: ToolChoice[] = ['never', 'once'];

export class PluginChoices {
  constructor(private readonly store: Store) {}

  tool(pluginId: string, { name }: { name: string }): ToolChoice {
    return this.of(pluginId)?.tools[name]?.choice ?? 'mode';
  }

  tools = (pluginId: string): Record<string, ToolChoice> => Object.fromEntries(Object.entries(this.of(pluginId)?.tools ?? {}).map(([name, { choice }]) => [name, choice]));

  setTool(manifest: Manifest, origin: PluginOrigin, name: string, choice: ToolChoice) {
    const tool = manifest.agent?.tools.find((one) => one.name === name);
    if (!tool) throw new ProblemError('invalid', `${manifest.name} has no such tool.`);
    const { tools, ...rest } = this.of(manifest.id) ?? { origin, accounts: {}, tools: {} };
    const others = Object.fromEntries(Object.entries(tools).filter(([one]) => one !== name));
    this.put(manifest.id, { ...rest, tools: choice === 'mode' ? others : { ...others, [name]: { choice, stamp: stampOf(manifest, tool) } } });
  }

  account(pluginId: string, { id }: Account): { filled: Record<string, string>; isPlain: boolean } {
    return this.of(pluginId)?.accounts[id] ?? { filled: {}, isPlain: false };
  }

  /** Null as long as the user has to fill in something. */
  chosen(pluginId: string, account: Account): Chosen | null {
    const { filled, isPlain } = this.account(pluginId, account);
    const isWhole = !accountFaults(account).length && account.fill.every(({ id }) => FillValue.safeParse(filled[id]).success) && (account.client !== undefined || (ClientId.safeParse(filled.client).success && !isKnownApp(filled.client!)));
    return isWhole ? { account, filled, isPlain: isPlain && mayBePlain(account) } : null;
  }

  setAccount({ id: pluginId, name }: Manifest, origin: PluginOrigin, account: Account, filled: Record<string, string>, isPlain: boolean) {
    const names = [...account.fill.map(({ id }) => id), ...(account.client === undefined ? ['client'] : [])];
    if (Object.keys(filled).some((one) => !names.includes(one))) throw new ProblemError('invalid', `${name} has no such field.`);
    for (const [one, value] of Object.entries(filled)) {
      const good = (one === 'client' ? ClientId : FillValue).safeParse(value);
      const label = one === 'client' ? 'ID of your app' : account.fill.find(({ id }) => id === one)!.name;
      if (!good.success) throw new ProblemError('invalid', `“${label}” is ${good.error.issues[0]!.message}.`);
    }
    if (filled.client !== undefined && isKnownApp(filled.client)) throw new ProblemError('invalid', 'This is the ID of an app of Microsoft itself. With it a plugin could do all that this app may do.', 'Use the ID of an app of your own or of your organisation.');
    if (isPlain && !mayBePlain(account)) throw new ProblemError('invalid', 'This sign-in cannot use an address without a path.');
    const { accounts, ...rest } = this.of(pluginId) ?? { origin, accounts: {}, tools: {} };
    this.put(pluginId, { ...rest, accounts: { ...accounts, [account.id]: { filled, isPlain } } });
  }

  /** Another version is in use, or the same after a start. What was chosen for something else does not count any more. */
  settle(manifest: Manifest, origin: PluginOrigin) {
    const kept = this.of(manifest.id);
    if (!kept) return;
    if (kept.origin.kind !== origin.kind || kept.origin.address !== origin.address) return this.forget(manifest.id);
    const tools = Object.fromEntries(Object.entries(kept.tools).filter(([name, { choice, stamp }]) => {
      const tool = manifest.agent?.tools.find((one) => one.name === name);
      return !GOES_BACK.includes(choice) || (tool && stampOf(manifest, tool) === stamp);
    }));
    const accounts = Object.fromEntries(manifest.accounts.flatMap((account) => {
      const had = kept.accounts[account.id];
      if (!had) return [];
      const filled = Object.fromEntries(Object.entries(had.filled).filter(([id]) => (id === 'client' ? account.client === undefined : account.fill.some((one) => one.id === id))));
      return [[account.id, { filled, isPlain: had.isPlain && mayBePlain(account) }]];
    }));
    const next = { ...kept, tools, accounts };
    if (JSON.stringify(next) !== JSON.stringify(kept)) this.put(manifest.id, next);
  }

  forget(pluginId: string) {
    const { [pluginId]: had, ...others } = this.all();
    if (had) this.store.setSetting(NAME, JSON.stringify(others));
  }

  private of = (pluginId: string): Kept | undefined => (Object.hasOwn(this.all(), pluginId) ? this.all()[pluginId] : undefined);

  private put(pluginId: string, one: Kept) {
    this.store.setSetting(NAME, JSON.stringify({ ...this.all(), [pluginId]: one }));
  }

  private all(): Record<string, Kept> {
    const text = this.store.setting(NAME);
    return text === null ? {} : z.record(z.string(), Kept).parse(JSON.parse(text));
  }
}
