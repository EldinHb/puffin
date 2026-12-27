/** A public name as others know it. An address in numbers or a name of this computer or network has no owner that a person can know. */
export const isHost = (host: string) =>
  host.length <= 253 && /^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]([a-z0-9-]{0,61}[a-z0-9])$/.test(host) && !/\.(local|localhost|internal|lan|home|arpa|test|invalid)$/.test(host);
