import { z } from 'zod';
import { isHost } from './hosts.ts';

// Accounts that the user signs in to for a plugin: what the plugin asks for, and what is known of the sign-in. The window
// shows with it where somebody signs in, the checker says what is wrong with it, and the engine looks again before it makes
// a request. Never a token: only the engine has those.

/** The id of an app in the registration of a service. It is no secret. */
export const ClientId = z.string().regex(/^[\w.:-]{1,200}$/, 'the ID of an app, without spaces');
/** A part of an address that the user fills in. It can never lead to another site or path. */
export const FillValue = z.string().regex(/^(?!.*\.\.)[A-Za-z0-9]([A-Za-z0-9.-]{0,126}[A-Za-z0-9])?$/, 'an ID or a domain, with letters, digits, dots and dashes only');

const shortId = z.string().regex(/^[a-z][a-zA-Z0-9]{0,39}$/, 'a name such as teams');
export const Account = z.strictObject({
  id: shortId,
  name: z.string().min(1).max(40),
  /** Where the user signs in, and where the tokens come from. `{tenant}` stands for the `fill` with that id. */
  authorize: z.string().max(500),
  token: z.string().max(500),
  /** Without it the user fills it in. */
  client: ClientId.optional(),
  fill: z.array(z.strictObject({ id: shortId, name: z.string().min(1).max(40), hint: z.string().max(100).default('') })).max(3).default([]),
  /** Goes along to `authorize`, as it is. */
  parameters: z.record(z.string().regex(/^[a-z][a-z0-9_]{0,39}$/, 'a name such as access_type'), z.string().regex(/^[\x20-\x7e]{1,200}$/, 'plain letters')).default({}),
  scopes: z.array(z.string().regex(/^[\x21\x23-\x5b\x5d-\x7e]{1,200}$/, 'one scope, without spaces')).min(1).max(30),
  /** The only sites that get the token. */
  hosts: z.array(z.string().refine(isHost, 'the exact name of a public site such as api.example.com')).min(1).max(5),
  /** How the browser finds this computer. */
  loopback: z.enum(['localhost', '127.0.0.1']).default('localhost'),
});
export type Account = z.infer<typeof Account>;

/** What Puffin fills in itself, or what changes how the answer comes. */
const OURS = ['response_type', 'response_mode', 'client_id', 'client_secret', 'redirect_uri', 'scope', 'state', 'nonce', 'code', 'code_challenge', 'code_challenge_method', 'code_verifier', 'grant_type', 'refresh_token'];
const plainName = (name: string) => {
  let plain = name;
  for (let times = 0; times < 3; times++) {
    try {
      plain = decodeURIComponent(plain);
    } catch {
      break;
    }
  }
  return plain.toLowerCase().replace(/[^a-z0-9]/g, '');
};
const OURS_PLAIN = new Set(OURS.map(plainName));
/** Whether Puffin fills this in itself, however it is written. */
export const isOurs = (name: string) => OURS_PLAIN.has(plainName(name));

const PART = /^\{([a-zA-Z0-9]+)\}$/;
/** Of an address with parts that the user fills in. Null when it is no address where one could sign in. */
function siteOf(address: string): { host: string; parts: string[] } | null {
  const found = /^https:\/\/([a-z0-9.-]+)((?:\/(?:[\w.~-]+|\{[a-zA-Z0-9]+\}))+)$/.exec(address);
  return found && isHost(found[1]!) && URL.canParse(`https://${found[1]}`) && new URL(`https://${found[1]}`).host === found[1] && !found[2]!.split('/').some((part) => /^\.+$/.test(part)) ? { host: found[1], parts: found[2]!.slice(1).split('/') } : null;
}

export const signInHost = ({ authorize }: Pick<Account, 'authorize'>) => siteOf(authorize)?.host ?? '';
export const tokenHost = ({ token }: Pick<Account, 'token'>) => siteOf(token)?.host ?? '';

/** With where in the account, and what is wrong there. Also what a schema cannot say. */
export function accountFaults(account: Account): [string, string][] {
  const { authorize, token, fill, parameters } = account;
  const faults: [string, string][] = [];
  for (const [where, address] of [['authorize', authorize], ['token', token]] as const) {
    const site = siteOf(address);
    if (!site) faults.push([where, 'This has to be an address such as https://login.example.com/authorize: https, on the usual port, and nothing after the path. What the user fills in is a whole part of the path, such as /{tenant}/. Other fields go in “parameters”.']);
    for (const part of site?.parts ?? []) {
      const id = PART.exec(part)?.[1];
      if (id !== undefined && !fill.some((one) => one.id === id)) faults.push([where, `There is no “${id}” in “fill”.`]);
    }
  }
  for (const [index, { id }] of fill.entries()) {
    if (isOurs(id)) faults.push([`fill.${index}.id`, `Puffin fills in “${id}” itself. Choose another name.`]);
    if (fill.findIndex((one) => one.id === id) !== index) faults.push([`fill.${index}.id`, `There are two with the name “${id}”.`]);
    if (!authorize.includes(`/{${id}}`) && !token.includes(`/{${id}}`)) faults.push([`fill.${index}.id`, `Nothing uses “{${id}}”.`]);
  }
  if (account.client !== undefined && isKnownApp(account.client)) faults.push(['client', 'This is an app of Microsoft itself. Register one of your own, or let the user fill in the ID of theirs.']);
  for (const name of Object.keys(parameters)) if (isOurs(name)) faults.push([`parameters.${name.slice(0, 40)}`, 'Puffin fills this in itself.']);
  return faults;
}

/** The address with what the user filled in, or null when that would change more than its own part. */
export function filledIn(address: string, filled: Record<string, string>): string | null {
  const site = siteOf(address);
  if (!site) return null;
  const parts: string[] = [];
  for (const part of site.parts) {
    const id = PART.exec(part)?.[1];
    if (id === undefined) parts.push(part);
    else if (Object.hasOwn(filled, id) && FillValue.safeParse(filled[id]).success) parts.push(filled[id]!);
    else return null;
  }
  const url = new URL(`https://${site.host}/${parts.join('/')}`);
  return url.host === site.host && url.pathname === `/${parts.join('/')}` && !url.search && !url.hash ? url.href : null;
}

export const MICROSOFT = 'login.microsoftonline.com';
/** For somebody who cannot change the registration of their app. Then the address to come back to has nothing after the port. */
export const mayBePlain = (account: Account) => signInHost(account) === MICROSOFT && tokenHost(account) === MICROSOFT && account.client === undefined;
/** What the user registers at the service, and with a port what goes along. The site is in it, so that an answer of one never counts for another. */
export function comesBackTo(account: Account, isPlain: boolean, port?: number): string {
  const sites = [...new Set([signInHost(account), tokenHost(account)])];
  return `http://${account.loopback}${port === undefined ? '' : `:${port}`}${isPlain && mayBePlain(account) ? '' : `/${sites.join('/')}`}`;
}

const HARMLESS = new Set(['openid', 'profile', 'email', 'offline_access']);
/** Whether this surely only reads. In doubt it does not. */
export const isReadScope = (scope: string) => HARMLESS.has(scope) || /(^|[.:])(Read|Read\.All|ReadBasic|ReadBasic\.All|readonly|read)$/.test(scope.split('/').at(-1)!);
export const onlyReadsWith = ({ scopes }: Pick<Account, 'scopes'>, more: string[] = []) => [...scopes, ...more].every(isReadScope);

/** Sites that are known to go with a place to sign in. Any other one is marked. */
const TOGETHER: Record<string, string[]> = {
  [MICROSOFT]: ['graph.microsoft.com', 'outlook.office.com', 'outlook.office365.com', 'management.azure.com', 'api.powerbi.com', 'dev.azure.com'],
  'accounts.google.com': ['googleapis.com'],
  'github.com': ['api.github.com'],
};
const isUnder = (host: string, top: string) => host === top || host.endsWith(`.${top}`);
/** Whether it is plain that this site belongs to where the user signs in. */
export function goesWith(account: Account, host: string): boolean {
  const site = signInHost(account);
  // Without a list of all domains of countries, only the same site or one below it is sure.
  return isUnder(host, site) || (TOGETHER[site] ?? []).some((top) => isUnder(host, top));
}

/**
 * Apps of Microsoft itself. Somebody who signs in with one of these gives a plugin all that this app may do, often without a
 * question. They come back at plain `http://localhost`, or could be tried there. The list is not complete, so the page also says it.
 * From https://learn.microsoft.com/en-us/power-platform/admin/apps-to-allow (18 March 2026) and
 * https://learn.microsoft.com/en-us/troubleshoot/azure/active-directory/verify-first-party-apps-sign-in (19 March 2026).
 */
const KNOWN_APPS = new Set([
  '04b07795-8ddb-461a-bbee-02f9e1bf7b46', // Microsoft Azure CLI
  '1950a258-227b-4e31-a9cf-717495945fc2', // Microsoft Azure PowerShell
  '1b730954-1685-4b74-9bfd-dac224a7b894', // Azure Active Directory PowerShell
  '90f610bf-206d-4950-b61d-37fa6fd1b224', // Aadrm Admin PowerShell
  '9bc3ab49-b65d-410a-85ad-de819febfddc', // SharePoint Online Management Shell
  '9cee029c-6210-4654-90bb-17e6e9d36617', // Power Platform CLI
  '14d82eec-204b-4c2f-b7e8-296a70dab67e', // Microsoft Graph Command Line Tools
  'de8bc8b5-d9f9-48b1-a8ad-b748da725064', // Graph Explorer
  'd3590ed6-52b3-4102-aeff-aad2292ab01c', // Microsoft Office
  '27922004-5251-4030-b22d-91ecd9a37ea4', // Outlook Mobile
  '1fec8e78-bce4-4aaf-ab1b-5451cc387264', // Microsoft Teams
  '5e3ce6c0-2b1f-4285-8d4b-75ee78787346', // Microsoft Teams Web Client
  'ab9b8c07-8f02-4f72-87fa-80105867a763', // OneDrive SyncEngine
  'b26aadf8-566f-4478-926f-589f601d9c74', // OneDrive
  'af124e86-4e96-495a-b70a-90f90ab96707', // OneDrive iOS App
  'f05ff7c9-f75a-4acd-a3b5-f4b6a870245d', // SharePoint Android
  'd326c1ce-6cc6-4de2-bebc-4591e5e13ef0', // SharePoint
  '04f0c124-f2bc-4f59-8241-bf6df9866bbd', // Visual Studio
  'aebc6443-996d-45c2-90f0-388ff96faa56', // Visual Studio Code
  'a69788c6-1d43-44ed-9ca3-b83e194da255', // Azure Data Studio
  'c44b4083-3bb0-49c1-b47d-974e53cbdf3c', // Azure Portal
  '7f67af8a-fedc-4b08-8b4e-37c4d127b6cf', // Power BI Desktop
  '871c010f-5e61-4fb1-83ac-98610a7e9110', // Power BI
  '386ce8c0-7421-48c9-a1df-2a532400339f', // Power Automate Desktop
  'e9c51622-460d-4d3d-952d-966a5b1da34c', // Microsoft Edge
  'f44b1140-bc5e-48c6-8dc0-5cf5a53c0e34', // Microsoft Edge
  '4813382a-8fa7-425e-ab75-3b753aab3abb', // Microsoft Authenticator
  '9ba1a5c7-f17a-4de9-a1f1-6178c8d51223', // Intune Company Portal
  '66375f6b-983f-4c2c-9701-d680650f588f', // Microsoft Planner
  '22098786-6e16-43cc-a27d-191a01a1e3b5', // Microsoft To-Do
  '57336123-6e14-4acc-8dcf-287b6088aa28', // Microsoft Whiteboard
]);
export const isKnownApp = (client: string) => KNOWN_APPS.has(client.toLowerCase());

/** What the page of the plugin shows of one of `manifest.accounts`. */
export const GivenAccount = z.object({
  /**
   * "fill": the user has to fill in something first. "again": the service did not renew it. "locked": the app has not opened
   * it yet, which takes a moment. "lost": the Keychain did not open it. A failed sign-in is "out", with a `problem`.
   */
  state: z.enum(['fill', 'out', 'signing-in', 'in', 'again', 'locked', 'lost']),
  /** Why the last sign-in did not work. "address": nothing came back, or the address did not fit. */
  problem: z.object({ kind: z.enum(['refused', 'admin', 'late', 'failed']), /** The code of the service, when it has a known form. */ code: z.string().nullable() }).nullable(),
  /** With whom, when the service said so by itself. */
  as: z.string().nullable(),
  since: z.number().nullable(),
  /** Scopes that the service gave and nobody asked for. */
  more: z.array(z.string()),
  /** What the user filled in, with the ID of the app as "client". */
  filled: z.record(z.string(), z.string()),
  isPlain: z.boolean(),
});
export type GivenAccount = z.infer<typeof GivenAccount>;

/** GET and HEAD, by their exact names. All others count as sending, also when a service only looks something up. */
export const onlyAsks = (method: unknown) => method === undefined || method === 'GET' || method === 'HEAD';
/** Whether a `fetch` sends something in the name of the user. Then they have to have done something for it. */
export const sendsAsUser = ({ method, key, account }: { method?: unknown; key?: unknown; account?: unknown }) => !onlyAsks(method) && ((key ?? null) !== null || (account ?? null) !== null);

/** With “Don’t ask” for a tool that can send or change something. */
export const SENDS_WITHOUT = 'Agents can then send as you without asking, also when something that they read tells them to.';

/** Whether agents have to ask before they use a tool of a plugin. "mode": as the mode of the chat says. Only the user chooses. */
export const ToolChoice = z.enum(['mode', 'always', 'once', 'never', 'off']);
export type ToolChoice = z.infer<typeof ToolChoice>;
