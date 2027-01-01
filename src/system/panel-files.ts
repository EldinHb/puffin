// How the files of a panel are given out: by the app to its own panels, and by the engine to those in the browser of
// another device. Both serve exactly the files that the user agreed to, out of memory, with the same policy.

const TYPES: Record<string, string> = {
  html: 'text/html; charset=utf-8', js: 'text/javascript; charset=utf-8', mjs: 'text/javascript; charset=utf-8', css: 'text/css; charset=utf-8', json: 'application/json', svg: 'image/svg+xml',
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif', woff2: 'font/woff2', mp3: 'audio/mpeg', mp4: 'video/mp4', webm: 'video/webm',
};

export const panelType = (path: string) => TYPES[/\.(\w+)$/.exec(path)?.[1]?.toLowerCase() ?? ''] ?? 'application/octet-stream';

/**
 * `sandbox` without more takes its origin away, and with it all storage and workers of the kind that stay. Nothing in
 * it lets a panel open, print, download or show a dialog. With `allow-forms` its code hears that a form is sent;
 * without it there is no such event. `form-action` keeps the form itself in. All that it loads is in its folder, which
 * `own` names: "'self'", or the address of the folder where a browser does not take that for a page without an origin.
 */
export const panelPolicy = (own: string) =>
  [
    'sandbox allow-scripts allow-forms', "default-src 'none'", `script-src ${own}`, `style-src ${own} 'unsafe-inline'`, `img-src ${own} data: blob:`, `font-src ${own} data:`, `media-src ${own} data: blob:`,
    "connect-src 'none'", "frame-src 'none'", "worker-src 'none'", "form-action 'none'", "base-uri 'none'",
  ].join('; ');

/** A path as it is in an address, as the name of a file. Null when it is not one. */
export function decodedPath(path: string): string | null {
  try {
    return decodeURIComponent(path);
  } catch {
    return null;
  }
}

/** The other way round. */
export const encodedPath = (file: string) => file.split('/').map(encodeURIComponent).join('/');
