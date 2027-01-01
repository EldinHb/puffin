import { z } from 'zod';

/** An error for a person: what went wrong and, when there is something to do about it, what to do. */
export const Problem = z.object({
  code: z.enum([
    'invalid', // the request does not make sense
    'not-found',
    'busy', // the agent is still working in this chat
    'already-delivered', // the agent has this message, so it cannot be taken back
    'nothing-to-continue',
    'already-answered',
    'folder-missing',
    'no-access', // the system does not let Puffin read or write there
    'disk-full',
    'not-trusted', // the user has to trust the project's folder first
    'folder-changed', // what the folder brings along changed while the user was deciding
    'no-git', // no checkpoints, because the folder is not in a git repository
    'no-commits', // no copy to work in, because the repository has no commit yet
    'setup-failed', // the project's setup command did not work in the copy
    'conflict', // the work changes the same lines as newer commits of the project; offer solveConflict
    'outdated', // the branch was rewritten since the work began, or has newer commits that Accept would mix in; offer solveConflict, which may need no agent
    'cannot-accept', // something in the user's own folder is in the way, such as a file they are changing
    'over-limit', // the chat used what the user allowed
    'too-late', // work went on, so this cannot be taken back any more
    'plugin-off',
    'no-account', // the plugin needs the user to sign in somewhere; offer the page of the plugin
    'no-key', // the plugin needs a key of a service that the user did not give; offer the page of the plugin
    'has-key', // what would be sent has something that looks like a key; ask, and send it with `isMeant` when the user says so
    'sent-otherwise', // an earlier try is there, with the words from before a change; keep what the user wrote, it can go as a new one
    'file-changed', // it is not on the disk as the user last saw it; ask which one stays
    'command-failed', // a program of the user, such as git or a hook, said no; the message is what it said
    'diverged', // both sides have new commits; ask how to bring them together
    'github-unavailable', // `gh` is missing, not signed in, or cannot reach it
    'agent-unavailable',
    'agent-not-installed',
    'agent-not-signed-in',
    'agent-failed',
    'agent-at-limit', // what the user may use of the agent is used up; `until` says when it is over, when the agent says it
    'engine-replaced', // an engine from another version is finishing its work
    'offline', // no connection to the engine
    'engine-hangs', // the engine is there and does not answer; offer to restart it
    'data-damaged', // the database cannot be read; offer to start fresh
    'data-newer', // a newer version of Puffin wrote the database
    'remote-off', // nobody can come from afar now
    'not-paired', // the engine does not know this device (any more); offer to pair it
    'wrong-code', // the pairing code is not right, was used, or is too old
    'too-many', // too many tries or connections at once; try again in a moment
    'page-outdated', // the page is from another build than the engine; load it again
    'other-version', // a client that is no page speaks another version of the protocol; one of the two has to be updated
    'only-there', // only the app on the computer of the engine can do this
    'app-closed', // the browser is in the app on the computer of the engine, which is not open there; it goes on by itself once it is, and `openApp` can open it
    'internal',
  ]),
  message: z.string(),
  fix: z.string().nullable(),
  /** When it is over by itself. Absent when nobody knows. */
  until: z.number().optional(),
});
export type Problem = z.infer<typeof Problem>;

/** Throw this to show a problem to the user. Any other error is a fault in Puffin itself. */
export class ProblemError extends Error {
  readonly problem: Problem;

  constructor(code: Problem['code'], message: string, fix: string | null = null, until?: number) {
    super(message);
    this.problem = { code, message, fix, ...(until !== undefined && { until }) };
  }
}

export function toProblem(error: unknown): Problem {
  if (error instanceof ProblemError) return error.problem;
  return {
    code: 'internal',
    message: 'Something went wrong inside Puffin.',
    fix: 'Try again. The details are in engine.log in the data folder.',
  };
}
