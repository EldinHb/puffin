import { z } from 'zod';

// Puffin's own rules for when an agent has to ask. They count in one mode only: “Auto with Puffin's safeguards”,
// for who has no Auto of its own. In the agent's own Auto only the check of that agent decides, and Ask, Accept
// edits, Plan and Full access do what they say. Only the user turns one off, in the window.

export const SafeguardId = z.enum(['push', 'post', 'lost', 'own-folder', 'outside', 'others-code', 'hooks', 'tools', 'unreadable']);
export type SafeguardId = z.infer<typeof SafeguardId>;

export const Safeguard = z.object({
  id: SafeguardId,
  name: z.string(),
  /** One sentence: when it asks. */
  about: z.string(),
  isOn: z.boolean(),
  isOnByDefault: z.boolean(),
});
export type Safeguard = z.infer<typeof Safeguard>;

/** In the order of the page. */
export const SAFEGUARDS: Omit<Safeguard, 'isOn'>[] = [
  { id: 'push', name: 'Pushes', about: 'Asks before a command that pushes to a remote.', isOnByDefault: true },
  { id: 'post', name: 'Posts and other things that go out', about: 'Asks before a comment, a release, publishing or anything else that is sent, also by a click in the browser.', isOnByDefault: true },
  { id: 'lost', name: 'Work that cannot be got back', about: 'Asks before a change that no checkpoint holds, such as to ignored files, stashes and branches.', isOnByDefault: true },
  { id: 'own-folder', name: 'Your own folder', about: 'Asks before a change to your own folder or git repository, past the copy of the chat.', isOnByDefault: true },
  { id: 'outside', name: 'Files outside the project', about: 'Asks before a change to a file outside the project, and before reading where keys are kept.', isOnByDefault: true },
  { id: 'others-code', name: 'Code of someone else', about: 'Asks before a command that may run the code of a copy with the work of somebody else.', isOnByDefault: true },
  { id: 'hooks', name: 'Files that run things by themselves', about: 'Asks before a change to a script that a hook starts, or to where git or another project reads settings.', isOnByDefault: true },
  { id: 'tools', name: 'Tools of servers and plugins', about: 'Asks before a tool of your MCP servers, or of a plugin that can change or send something.', isOnByDefault: true },
  { id: 'unreadable', name: 'What Puffin cannot read', about: 'Asks before a command whose effect Puffin cannot tell from its words.', isOnByDefault: true },
];

/** What stays closed in every mode, whatever is off here. For the page, under the list. */
export const ALWAYS_CLOSED = 'Always closed, in every mode: a repository that you let agents only read, your own deny rules and the settings of your organisation, and the sandbox when you turned it on for a project. Puffin’s own data and the files that it keeps are closed too, except in an agent’s own Auto and in Full access.';

/** What the page says above the list. */
export const SAFEGUARDS_ARE = 'These are Puffin’s own rules, with no model that judges. They count only for chats in “Auto with Puffin’s safeguards”, which is there for a model or account without an Auto of its own. In an agent’s own Auto only the check of that agent decides.';
