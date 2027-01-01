// What changes in a request and its answer on the way between a device and a server on localhost. The server hears what it
// would hear from a browser on this computer, and the device keeps what is Puffin's: every port of an address has the same
// cookies, so a page of such a server could otherwise sign the device out.

type Headers = NodeJS.Dict<string[]>;

/** What is about one connection and not about what is sent over it. */
const HOP_BY_HOP = ['connection', 'keep-alive', 'proxy-connection', 'proxy-authenticate', 'proxy-authorization', 'te', 'trailer', 'transfer-encoding', 'upgrade'];
/** What a server says about the whole address, or all of the computer's name, and so about Puffin too. */
const OF_THE_ADDRESS = ['clear-site-data', 'strict-transport-security', 'alt-svc'];

const isOfPuffin = (name: string) => name.trim().toLowerCase().startsWith('__host-puffin');

function* passing(headers: Headers): Generator<[string, string[]]> {
  const named = (headers.connection ?? []).flatMap((one) => one.split(',')).map((one) => one.trim().toLowerCase());
  for (const [name, values] of Object.entries(headers)) {
    if (values && !HOP_BY_HOP.includes(name) && !named.includes(name)) yield [name, values];
  }
}

/** For the server on `port`. `origin` is where the device is, as a browser writes it. */
export function toServer(headers: Headers, port: number, origin: string): Record<string, string | string[]> {
  const there = `http://localhost:${port}`;
  const sent: Record<string, string | string[]> = {};
  for (const [name, values] of passing(headers)) {
    // Who is behind Tailscale is nothing to the server, and what says where the request came from would make it refuse it.
    if (name === 'expect' || name === 'forwarded' || name.startsWith('x-forwarded-') || name.startsWith('tailscale-')) continue;
    if (name === 'cookie') {
      const kept = values.flatMap((one) => one.split(';')).map((one) => one.trim()).filter((one) => one && !isOfPuffin(one.replace(/^=+\s*/, '')));
      if (kept.length) sent.cookie = kept.join('; ');
    } else if (name === 'origin') sent.origin = there;
    else if (name === 'referer') sent.referer = values.map((one) => (one.startsWith(`${origin}/`) ? there + one.slice(origin.length) : one));
    else sent[name] = values;
  }
  sent.host = `localhost:${port}`;
  return sent;
}

/** For the device, of what the server on `port` answered. */
export function fromServer(headers: Headers, port: number, origin: string): Record<string, string[]> {
  const sent: Record<string, string[]> = {};
  for (const [name, values] of passing(headers)) {
    if (OF_THE_ADDRESS.includes(name)) continue;
    if (name === 'set-cookie') {
      const kept = values
        .filter((one) => !isOfPuffin(one.split(';')[0]!.trim().replace(/^=+\s*/, '')))
        // A cookie for "localhost" would not count at the address of the device.
        .map((one) => one.replace(/;\s*domain\s*=\s*\.?(?:localhost|127\.0\.0\.1|\[::1\])\s*(?=;|$)/gi, ''));
      if (kept.length) sent[name] = kept;
    } else if (name === 'location' || name === 'content-location') sent[name] = values.map((one) => atDevice(one, port, origin));
    else sent[name] = values;
  }
  return sent;
}

/** An address of the server itself becomes that of the device. Every other one stays. */
function atDevice(address: string, port: number, origin: string): string {
  const found = /^(?:http:)?\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1?\])(?::(\d+))?(?=[/?#]|$)/i.exec(address);
  return found && Number(found[1] ?? 80) === port ? origin + address.slice(found[0].length) : address;
}
