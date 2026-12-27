import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createServer } from 'node:https';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Way } from '../src/engine/plugin-net.ts';

// A service to sign in to, on this computer. Its names are those of real sites, and nothing goes there. It takes exactly the
// form in which Microsoft takes it, and is strict where some others are: a refresh token works once.

export const NAMES = ['login.microsoftonline.com', 'graph.microsoft.com', 'login.example.com', 'tokens.example.com', 'api.example.com'];

export interface SignInServer {
  way: Way;
  /** What came to the token site, as a form. */
  asked: (URLSearchParams & { headers?: IncomingMessage['headers'] })[];
  /** What came to the other sites. */
  seen: { host: string; method: string; url: string; headers: IncomingMessage['headers']; body: string }[];
  /** For the next ones, and until it is changed. */
  lasts: number;
  scope: string | null;
  isStrict: boolean;
  /** Answers in the place of the token site, when it returns true. */
  instead: ((form: URLSearchParams, response: ServerResponse) => boolean | Promise<boolean>) | null;
  /** Answers in the place of the other sites. */
  service: ((request: IncomingMessage, response: ServerResponse, token: string) => void) | null;
  idToken: ((nonce: string | null) => object) | null;
  /** Tokens that work now. */
  live: Set<string>;
  /** Does what the browser and the user do. Gives where it ends. */
  browse(address: string, change?: (url: URL) => void): string;
  close(): void;
}

export async function signInServer(): Promise<SignInServer> {
  const folder = mkdtempSync(join(tmpdir(), 'puffin-sign-in-'));
  const [key, cert] = [join(folder, 'key.pem'), join(folder, 'cert.pem')];
  execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-days', '2', '-subj', '/CN=example.com', '-addext', `subjectAltName=${NAMES.map((name) => `DNS:${name}`).join()}`, '-keyout', key, '-out', cert], { stdio: 'ignore' });
  const ca = readFileSync(cert, 'utf8');
  /** By code: what has to come with it. */
  const codes = new Map<string, { redirect: string; challenge: string; client: string; scope: string; nonce: string | null }>();
  const refreshes = new Set<string>();

  const server = createServer({ key: readFileSync(key), cert: ca }, (request, response) => {
    let body = '';
    request.on('data', (part) => (body += String(part)));
    request.on('end', () => void answer(request, response, body));
  });
  const json = (response: ServerResponse, status: number, value: object) => response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(value));
  const give = (response: ServerResponse, scope: string, more: object = {}) => {
    const [access_token, refresh_token] = [`access-${randomUUID()}`, `refresh-${randomUUID()}`];
    one.live.add(access_token);
    refreshes.add(refresh_token);
    json(response, 200, { token_type: 'Bearer', access_token, expires_in: one.lasts, scope: one.scope ?? scope, ...(scope.includes('offline_access') && { refresh_token }), ...more });
  };
  const answer = async (request: IncomingMessage, response: ServerResponse, body: string) => {
    if (!/\/token$/.test(request.url!)) {
      one.seen.push({ host: request.headers.host!, method: request.method!, url: request.url!, headers: request.headers, body });
      const token = /^Bearer (.*)$/.exec(request.headers.authorization ?? '')?.[1] ?? '';
      if (one.service) return one.service(request, response, token);
      return void response.writeHead(!token || one.live.has(token) ? 200 : 401).end(one.live.has(token) ? 'fine' : 'no');
    }
    const form: SignInServer['asked'][number] = new URLSearchParams(body);
    form.headers = request.headers;
    one.asked.push(form);
    if (await one.instead?.(form, response)) return;
    const no = (error: string, description = '') => json(response, 400, { error, error_description: description });
    // Then it takes it for a page in a browser.
    if (request.headers.origin !== undefined) return void no('invalid_request', 'AADSTS9002326: a page');
    if (request.method !== 'POST' || request.headers['content-type'] !== 'application/x-www-form-urlencoded') return void no('invalid_request');
    if (form.has('client_secret')) return void no('invalid_client');
    if (form.get('grant_type') === 'authorization_code') {
      const known = codes.get(form.get('code') ?? '');
      codes.delete(form.get('code') ?? '');
      const fits = known && known.redirect === form.get('redirect_uri') && known.client === form.get('client_id') && known.scope === form.get('scope') && known.challenge === createHash('sha256').update(form.get('code_verifier') ?? '').digest('base64url');
      if (!fits) return void no('invalid_grant');
      return give(response, known.scope, one.idToken ? { id_token: `x.${Buffer.from(JSON.stringify(one.idToken(known.nonce))).toString('base64url')}.x` } : {});
    }
    const old = form.get('refresh_token') ?? '';
    if (form.get('grant_type') !== 'refresh_token' || !refreshes.has(old)) return void no('invalid_grant', 'AADSTS70008: over');
    if (one.isStrict) refreshes.delete(old);
    give(response, form.get('scope')!);
  };
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  rmSync(folder, { recursive: true });

  const one: SignInServer = {
    asked: [], seen: [], lasts: 3600, scope: null, isStrict: true, instead: null, service: null, idToken: null, live: new Set(),
    way: {
      port: (server.address() as AddressInfo).port, ca, isPublic: () => true,
      lookup: ((host: string, _: object, done: (error: Error | null, all: { address: string; family: number }[]) => void) => done(null, NAMES.includes(host) ? [{ address: '127.0.0.1', family: 4 }] : [])) as unknown as Way['lookup'],
    },
    browse(address, change) {
      const url = new URL(address);
      const get = (name: string) => {
        const all = url.searchParams.getAll(name);
        if (all.length > 1) throw new Error(`${name} is there twice.`);
        return all[0] ?? null;
      };
      if (get('response_type') !== 'code' || get('code_challenge_method') !== 'S256' || !get('code_challenge') || !get('state') || !get('client_id')) throw new Error('This is no sign-in.');
      if (url.hostname === 'login.microsoftonline.com' && (get('response_mode') !== 'query' || get('prompt') !== 'select_account')) throw new Error('Microsoft gets more.');
      const code = randomUUID();
      codes.set(code, { redirect: get('redirect_uri')!, challenge: get('code_challenge')!, client: get('client_id')!, scope: get('scope')!, nonce: get('nonce') });
      const back = new URL(get('redirect_uri')!);
      back.searchParams.set('code', code);
      back.searchParams.set('state', get('state')!);
      change?.(back);
      return back.href;
    },
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
  return one;
}
