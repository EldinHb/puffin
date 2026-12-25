import { z } from 'zod';
import { Theme } from './look.ts';

const id = z.string().min(1);

/**
 * Which files something is about: the user's own folder, or the copy of it in which the agent of one
 * chat works. Everything that shows files or runs in a folder has one, and says it on the screen.
 * A chat that works in the folder itself, or has no copy yet, has no "copy".
 */
export const Place = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('own'), repositoryId: id }),
  z.strictObject({ kind: z.literal('copy'), chatId: id, repositoryId: id }),
]);
export type Place = z.infer<typeof Place>;

/**
 * What a plugin may use of others. A built-in category offers its calls under these names, and Puffin
 * checks them at every call. What an outside plugin can never get has no name here: approvals, Needs you,
 * spending, a terminal, a push, and anything that is posted.
 */
export const Permission = z.enum(['files:read', 'files:write', 'git:read', 'git:write', 'github:read', 'chats:draft']);
export type Permission = z.infer<typeof Permission>;

/** What a plugin says about itself. Only data, so it can be shown and checked before anything of it runs. */
export const Manifest = z.strictObject({
  id: z.string().regex(/^[a-z][a-z0-9-]*$/),
  name: z.string().min(1),
  /** One sentence, for Settings. */
  description: z.string(),
  version: z.string(),
  /** Of this interface. A plugin for a newer one does not load. */
  api: z.literal(1),
  /** What it needs of this interface beyond 1.0, such as "1.2". */
  needs: z.string().regex(/^1\.\d{1,3}$/, 'a version such as 1.2').optional(),
  permissions: z.array(Permission).default([]),
  /** An icon in the rail, with a list in the sidebar. */
  categories: z.array(z.strictObject({ id, name: z.string(), icon: z.string(), /** From the top. Chats are 0. */ order: z.number() })).default([]),
  tabs: z.array(z.strictObject({ id, name: z.string(), icon: z.string(), /** It is in the `+` of a pane. For what has no category. */ isInPlus: z.boolean().default(false), /** Keys that it needs for itself while it has the focus, such as Control R. The key that starts the pane keys is never among them. */ keys: z.array(z.string()).default([]) })).default([]),
  /** What it always offers by name. Its window half can add those that depend on what is in view. */
  commands: z.array(z.strictObject({ id, name: z.string(), icon: z.string(), also: z.string().default(''), /** After the key that starts the pane keys. Puffin's own keys come first. */ paneKey: z.string().length(1).optional() })).default([]),
  /** It has a page in Settings. */
  hasSettings: z.boolean().default(false),
  /** Offered in Settings, Appearance. It counts when the user chooses it. */
  theme: Theme.optional(),
});
export type Manifest = z.infer<typeof Manifest>;

/** Of what an outside plugin can use. The first number is `api`. Within it things are only added. */
export const PLUGIN_API = '1.0';

/** What Puffin found in the folder of a plugin. With an "error" it does not load. */
export const Finding = z.object({
  level: z.enum(['error', 'warning']),
  /** A file, and in `plugin.json` the place in it, such as "plugin.json: theme.sizes.lh". */
  where: z.string(),
  message: z.string(),
});
export type Finding = z.infer<typeof Finding>;

export const Plugin = z.object({
  id,
  manifest: Manifest,
  isOn: z.boolean(),
  /** What stops when it is turned off, in words, such as "a program in a terminal". Say it before. */
  running: z.array(z.string()).default([]),
});
export type Plugin = z.infer<typeof Plugin>;
