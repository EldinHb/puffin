import { shownHost } from './addresses.ts';

// Electron has no window for a passkey: no sheet of the system and no code to scan. A site that offers one would lead
// the user to a page that waits for ever. So sites see a browser without them, and offer their other ways to sign in.

/** `WebAuth` is passkeys and security keys, which are one thing to a page. `FedCm` is a sign-in in a window of the browser, which is not there either. */
export const WITHOUT = 'WebAuth,FedCm';

/** What the console says then, by which Puffin hears it too: it needs nothing in the page that others do not have. A page that says the same only gets the same line. */
export const ASKED = 'This page asked for a passkey. Passkeys do not work in this browser.';

/** Of Chromium only the names are gone then, and a page that asks without looking still waits for ever. This answers at once. */
export const NO_PASSKEYS = `{
  const { warn } = console;
  const all = window.CredentialsContainer?.prototype;
  for (const name of all ? ['get', 'create'] : []) {
    const real = all[name];
    all[name] = { [name](options) {
      if (options?.publicKey) {
        if (options.mediation !== 'conditional') warn(${JSON.stringify(ASKED)});
        return Promise.reject(new DOMException('Passkeys do not work in this browser.', 'NotAllowedError'));
      }
      if (options?.identity || options?.digital) return Promise.reject(new DOMException('This does not work in this browser.', 'NotSupportedError'));
      return Reflect.apply(real, this, arguments);
    } }[name];
  }
}`;

/** For the user. It names what the button opens, because in a frame another site can have asked. */
export const noPasskeys = (url: URL | null) => `Passkeys do not work in this browser. Choose another way to sign in${url ? `, or open ${shownHost(url)} in your own browser` : ''}.`;
