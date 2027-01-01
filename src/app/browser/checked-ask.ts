import { browserRequests, FarBrowserMethod, ProblemError, type BrowserMethod } from '../../protocol/index.ts';

/** What somebody asks of the browser, real or played. Throws what is wrong with it. `by` is who asks from afar. */
export function checkedAsk(method: BrowserMethod, params: unknown, by: string | null): unknown {
  if (!Object.hasOwn(browserRequests, method)) throw new ProblemError('invalid', `The browser does not know “${method}”.`);
  if (by !== null && !FarBrowserMethod.safeParse(method).success) throw new ProblemError('only-there', 'Only the window on the computer itself can do this.');
  const checked = browserRequests[method].params.safeParse(params);
  if (!checked.success) throw new ProblemError('invalid', checked.error.issues[0]!.message);
  return checked.data;
}
