import { chmodSync, existsSync, realpathSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import type { Disk } from '../types.ts';

export const disk: Disk = {
  isMine: (stat) => stat.uid === process.getuid!(),
  isPrivate: (stat) => !(stat.mode & 0o077),
  canOthersWrite: (stat) => (stat.mode & 0o022) !== 0,
  setRights: (path, mode) => chmodSync(path, mode),
  commandToClose: (folder) => `chmod 700 '${folder}'`,

  ofSystem: new Set(['.file', '.nofollow', '.resolve', '.vol', 'Applications', 'Library', 'System', 'bin', 'boot', 'cores', 'dev', 'etc', 'lib', 'lib64', 'nix', 'opt', 'private', 'proc', 'run', 'sbin', 'sys', 'usr', 'var']),
  systemPlaces: () => ['/Applications', '/Library', '/System', '/bin', '/dev', '/nix', '/opt', '/private/etc', '/private/var/db', '/private/var/select', '/sbin', '/usr'].filter((path) => existsSync(path)),
  ofUser: ['/Users', '/Volumes', '/private/tmp', '/private/var/tmp', '/private/var/folders', '/opt/homebrew/var', '/usr/local/var'],
  tools: [
    '.volta', '.nvm', '.fnm', '.local/share/fnm', '.nodenv', '.bun/bin', '.bun/install/cache', '.deno/bin', 'Library/Caches/deno', '.yarn/berry/cache', '.asdf/installs', '.asdf/shims', '.local/share/mise/installs', '.local/share/mise/shims',
    '.pyenv', '.local/share/uv/python', '.rbenv', '.rvm/rubies', '.rvm/gems', '.rvm/bin', '.rvm/scripts', '.rustup', '.cargo/bin', '.cargo/registry', '.cargo/git', 'go/bin', 'go/pkg/mod', '.sdkman/candidates', '.m2/repository', '.m2/wrapper', '.gradle/wrapper',
    '.dotnet/sdk', '.dotnet/shared', '.dotnet/host', '.dotnet/packs', '.dotnet/dotnet', '.dotnet/sdk-manifests', '.dotnet/templates', '.nuget/packages', '.pub-cache/hosted',
    '.cache/ms-playwright', '.cache/puppeteer', 'Library/Caches/ms-playwright', 'Library/Caches/Cypress',
  ],

  /**
   * `git`, `python3` and `clang` in /usr/bin only look for the real ones, with a cache outside the
   * room, and complain on each call that they cannot write it. So the real ones come before them.
   */
  forRoom(env) {
    const link = '/var/db/xcode_select_link';
    if (!existsSync(link)) return {};
    const root = realpathSync(link);
    const there = (...names: string[]) => names.map((name) => join(root, name)).filter((path) => existsSync(path));
    const folders = there('Toolchains/XcodeDefault.xctoolchain/usr/bin', 'usr/bin');
    const [sdk] = there('Platforms/MacOSX.platform/Developer/SDKs/MacOSX.sdk', 'SDKs/MacOSX.sdk');
    if (!folders.length) return {};
    const all = (env.PATH ?? '').split(delimiter);
    const at = all.indexOf('/usr/bin');
    return at < 0 ? {} : { PATH: [...all.slice(0, at), ...folders, ...all.slice(at)].join(delimiter), ...(sdk && !env.SDKROOT && { SDKROOT: sdk }) };
  },
};
