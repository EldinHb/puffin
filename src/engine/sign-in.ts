import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { comesBackTo, filledIn, isOurs, MICROSOFT, ProblemError, signInHost, tokenHost, visible, type Account } from '../protocol/index.ts';

// OAuth 2 for an app without a secret: what goes to the browser, what may come back, and what goes to the token site. Only
// that. Where the tokens stay and who gets one is in plugin-accounts.ts.

/** An account with what the user filled in. */
export interface Chosen {
  account: Account;
  /** With the ID of the app as "client". */
  filled: Record<string, string>;
  isPlain: boolean;
}

/** One sign-in, as long as it goes on. */
export interface Started {
  /** What the browser opens. */
  address: string;
  /** Where it comes back, exactly as it is said to the service. */
  redirect: string;
  state: string;
  verifier: string;
  nonce: string | null;
}

export const clientOf = ({ account, filled }: Chosen) => account.client ?? filled.client;

const random = () => randomBytes(32).toString('base64url');

/** Both addresses with what was filled in. The checker looked at them when the plugin was installed, and nothing goes there without this. */
export function sitesOf({ account, filled }: Chosen): { authorize: string; token: string } {
  const [authorize, token] = [filledIn(account.authorize, filled), filledIn(account.token, filled)];
  if (authorize === null || token === null) throw new ProblemError('invalid', `What you filled in for ${account.name} does not fit in its address.`, 'Look at it on the page of the plugin.');
  return { authorize, token };
}

export function start(chosen: Chosen, port: number): Started {
  const { account, isPlain } = chosen;
  const client = clientOf(chosen);
  if (client === undefined) throw new ProblemError('invalid', `Fill in the ID of your app for ${account.name} first.`);
  const url = new URL(sitesOf(chosen).authorize);
  const [state, verifier] = [random(), random()];
  const nonce = account.scopes.includes('openid') ? random() : null;
  const redirect = comesBackTo(account, isPlain, port);
  for (const [name, value] of Object.entries(account.parameters)) {
    // Looked at by the checker too. This is what goes along, whatever that let through.
    if (isOurs(name)) throw new ProblemError('invalid', `A plugin cannot fill in “${visible(name).slice(0, 40)}” for a sign-in.`, 'Its author has to repair this.');
    url.searchParams.set(name, value);
  }
  if (signInHost(account) === MICROSOFT) {
    url.searchParams.set('response_mode', 'query');
    url.searchParams.set('prompt', 'select_account');
  }
  const ours = { response_type: 'code', client_id: client, redirect_uri: redirect, scope: account.scopes.join(' '), state, code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256', ...(nonce && { nonce }) };
  for (const [name, value] of Object.entries(ours)) url.searchParams.set(name, value);
  return { address: url.href, redirect, state, verifier, nonce };
}

export type Refusal = { kind: 'refused' | 'admin' | 'failed'; code: string | null };

/** Codes of Microsoft for something that only an admin can approve. From https://learn.microsoft.com/en-us/entra/identity-platform/reference-error-codes */
const ADMIN = /^AADSTS(90094|90095)$/;

/** In words of ours. What the service says itself is never shown: anybody can write there. */
export function refusalOf(error: string, about: string | null): Refusal {
  const code = /\bAADSTS\d{4,8}\b/.exec(about ?? '')?.[0] ?? (/^[a-z_]{3,40}$/.test(error) ? error : null);
  if (error === 'consent_required' || (code !== null && ADMIN.test(code))) return { kind: 'admin', code };
  return { kind: error === 'server_error' || error === 'temporarily_unavailable' ? 'failed' : 'refused', code };
}

const isSame = (one: string, other: string) => {
  const [a, b] = [createHash('sha256').update(one).digest(), createHash('sha256').update(other).digest()];
  return timingSafeEqual(a, b);
};

/** What the browser came back with, or null when this is not the answer to this sign-in: anybody can send something to the port. */
export function answerIn(address: string, { redirect, state }: Started, account: Account): { code: string } | Refusal | null {
  if (address.length > 20_000 || !URL.canParse(address)) return null;
  const [url, expected] = [new URL(address), new URL(redirect)];
  if (url.origin !== expected.origin || url.pathname !== expected.pathname || url.username || url.password) return null;
  const only = (name: string) => {
    const all = url.searchParams.getAll(name);
    return all.length === 1 ? all[0]! : null;
  };
  const said = only('state');
  if (said === null || !isSame(said, state)) return null;
  // Not all services say who they are. One that does has to be the one where this began.
  const from = url.searchParams.getAll('iss');
  if (from.length && !(from.length === 1 && URL.canParse(from[0]!) && new URL(from[0]!).origin === `https://${signInHost(account)}`)) return null;
  const error = only('error');
  if (error !== null) return refusalOf(error, only('error_description'));
  const code = only('code');
  return code ? { code } : null;
}

export const formForCode = (chosen: Chosen, { redirect, verifier }: Started, code: string) =>
  ({ grant_type: 'authorization_code', client_id: clientOf(chosen)!, scope: chosen.account.scopes.join(' '), code, redirect_uri: redirect, code_verifier: verifier });
export const formForRefresh = (chosen: Chosen, refresh: string) =>
  ({ grant_type: 'refresh_token', client_id: clientOf(chosen)!, scope: chosen.account.scopes.join(' '), refresh_token: refresh });

export interface Tokens {
  access: string;
  refresh: string | null;
  /** Null when the service does not say. */
  endsAt: number | null;
  /** Scopes that nobody asked for. */
  more: string[];
  as: string | null;
}

/** What a header can have. */
const TOKEN = /^[\x21-\x7e]{8,20000}$/;
const last = (scope: string) => scope.split('/').at(-1)!.toLowerCase();

/** What the token site gave, or why it did not. "failed" is about the service and can be over in a moment. */
export function tokensIn({ status, body }: { status: number; body: string }, chosen: Chosen, nonce: string | null, now = Date.now()): Tokens | Refusal {
  let said: Record<string, unknown>;
  try {
    said = JSON.parse(body) as Record<string, unknown>;
    if (typeof said !== 'object' || said === null) throw new Error();
  } catch {
    return { kind: 'failed', code: null };
  }
  if (status >= 500 || status === 429) return { kind: 'failed', code: null };
  if (typeof said.error === 'string') return refusalOf(said.error, typeof said.error_description === 'string' ? said.error_description : null);
  const { access_token: access, refresh_token: refresh, expires_in: lasts, token_type: kind, scope, id_token: idToken } = said;
  if (status !== 200 || typeof access !== 'string' || !TOKEN.test(access) || typeof kind !== 'string' || kind.toLowerCase() !== 'bearer' || (refresh !== undefined && (typeof refresh !== 'string' || !TOKEN.test(refresh)))) return { kind: 'failed', code: null };
  const seconds = Number(lasts);
  const { account } = chosen;
  const asked = new Set([...account.scopes, 'openid', 'profile', 'email', 'offline_access'].map(last));
  return {
    access,
    refresh: refresh ?? null,
    endsAt: Number.isFinite(seconds) && seconds > 0 ? now + seconds * 1000 : null,
    more: typeof scope === 'string' ? [...new Set(scope.split(' '))].filter((one) => one && one.length <= 200 && /^[\x21-\x7e]+$/.test(one) && !asked.has(last(one))).slice(0, 50) : [],
    as: typeof idToken === 'string' ? whoIn(idToken, chosen, nonce, now) : null,
  };
}

/**
 * With whom, for the page of the plugin, and null at the least doubt. It came straight from the token site over https, which
 * stands in for looking at its signature, so that site has to be the one where the user signed in.
 */
function whoIn(token: string, chosen: Chosen, nonce: string | null, now: number): string | null {
  const { account } = chosen;
  if (nonce === null || tokenHost(account) !== signInHost(account)) return null;
  try {
    const { iss, aud, exp, nonce: said, preferred_username: name, email } = JSON.parse(Buffer.from(token.split('.')[1]!, 'base64url').toString()) as Record<string, unknown>;
    const client = clientOf(chosen);
    if (typeof iss !== 'string' || new URL(iss).origin !== `https://${signInHost(account)}`) return null;
    if (aud !== client && !(Array.isArray(aud) && aud.length === 1 && aud[0] === client)) return null;
    if (typeof exp !== 'number' || exp * 1000 <= now || said !== nonce) return null;
    const who = [name, email].find((one) => typeof one === 'string');
    return typeof who === 'string' && who.length <= 200 && /\S/.test(who) && visible(who) === who && !/[\n\t]/.test(who) ? who : null;
  } catch {
    return null;
  }
}
