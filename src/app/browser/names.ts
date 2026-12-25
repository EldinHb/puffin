import { execFileSync } from 'node:child_process';

/**
 * Chromium looks up a name itself for `<link rel="dns-prefetch">`, also of a page that goes through the
 * door, and a name can hold data. The door does all the real lookups, so Chromium may do none. What stays
 * are this computer and the place of a company's proxy script, which Chromium has to load.
 */
export function lookupRule(settings: string): string {
  const script = /ProxyAutoConfigEnable : 1\b/.test(settings) && /ProxyAutoConfigURLString : (\S+)/.exec(settings)?.[1];
  const host = script && URL.canParse(script) ? new URL(script).hostname : '';
  return ['MAP * ~NOTFOUND', ...['localhost', '127.0.0.1', ...(/^[\w.-]+$/.test(host) ? [host] : [])].map((one) => `EXCLUDE ${one}`)].join(' , ');
}

/** What macOS says about proxies. */
export function proxySettings(): string {
  try {
    return process.platform === 'darwin' ? execFileSync('/usr/sbin/scutil', ['--proxy'], { encoding: 'utf8', timeout: 2000 }) : '';
  } catch {
    return '';
  }
}
