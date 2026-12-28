import { execFile } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { Rules, Sandbox } from '../types.ts';

const PROGRAM = '/usr/bin/sandbox-exec';

export const sandbox: Sandbox = {
  can: () => true,

  async around([program, args], rules, file) {
    if (!file) return [PROGRAM, ['-p', textOf(rules), program, ...args]];
    await writeFile(file, textOf(rules));
    return [PROGRAM, ['-f', file, program, ...args]];
  },

  sealed: (program, args) => [PROGRAM, ['-p', sealing(program), program, ...args]],

  looking: ([program, args], { writes, guarded, closed, open }) => [
    PROGRAM,
    ['-p', ['(version 1)(allow default)(deny file-write*)', rule('allow file-write*', [...writes, '/dev']), rule('deny file-write*', guarded), rule('deny file-read*', closed), rule('allow file-read*', [...open, ...writes]), '(allow file-read-metadata)(deny lsopen)(deny appleevent-send)(deny job-creation)'].join('\n'), program, ...args],
  ],

  // They always make files with a UUID as name among the temporary ones too.
  reading: ([program, args], room) => [
    PROGRAM,
    ['-p', String.raw`(version 1)(allow default)(deny network*)(deny file-write*)(allow file-write* (subpath ${JSON.stringify(realpathSync(room))}) (regex #"^/private/var/folders/[^/]+/[^/]+/T/[^/]*[0-9A-F][0-9A-F][0-9A-F][0-9A-F][0-9A-F][0-9A-F][0-9A-F][0-9A-F]-[0-9A-F][0-9A-F][0-9A-F][0-9A-F]-[^/]*$") (literal "/dev/null"))`, program, ...args],
  ],

  // macOS keeps these lines nowhere, so they have to be read while they come. That costs the system about a quarter
  // of one core, so it is only for a run that can end in a question.
  reports: {
    reader: (mark) => ['/bin/sh', ['-c', READER, 'sh', `processID == 0 AND eventMessage CONTAINS "${mark}"`]],

    read(line, wanted) {
      try {
        const { processID, senderImagePath, eventMessage } = JSON.parse(line) as Record<string, unknown>;
        if (processID !== 0 || typeof senderImagePath !== 'string' || !senderImagePath.endsWith('/Sandbox') || typeof eventMessage !== 'string') return null;
        const [said, mark, ...more] = eventMessage.split('\n');
        // A name can have a line end in it, and then this is only a part of it.
        return mark === wanted && !more.length ? said! : null;
      } catch {
        return null; // The first line says what it looks for.
      }
    },

    about(said) {
      const [, what, about] = /^(?:\d+ duplicate reports? for )?Sandbox: .*?\(\d+\) deny\(\d+\) (\S+) (.*)$/.exec(said) ?? [];
      if (what?.startsWith('file-read')) return { place: about! };
      const port = what === 'network-outbound' && /^(?:remote:.*:|localhost:)(\d{1,5})$/.exec(about!)?.[1];
      return port ? { port: Number(port) } : {};
    },

    provoke: (path, mark, timeout) =>
      new Promise((resolve) => execFile(PROGRAM, ['-p', `(version 1)(allow default)(deny file-read* (literal ${JSON.stringify(path)}) ${marked(mark)})`, '/bin/cat', path], { timeout }, () => resolve())),

    isOf: (said, path) => said.endsWith(` ${path}`),
  },
};

/**
 * The reader goes when its input ends, so also when the engine is killed. When all else fails it ends by
 * itself, some time after the longest command.
 */
const READER = '/usr/bin/log stream --timeout 40m --style ndjson --predicate "$1" & reader=$!; trap "kill $reader 2>/dev/null" EXIT; trap exit TERM INT HUP; cat >/dev/null';

/** For a rule: what it refuses gets this mark in the log. */
export const marked = (mark: string) => `(with message ${JSON.stringify(mark)})`;

/** Without any place there is no rule: one that names nothing counts for everything. */
const rule = (what: string, places: string[], mark = '') => (places.length ? `(${what} ${places.map((one) => `(subpath ${JSON.stringify(one)})`).join(' ')} ${mark})` : '');

/** Programs outside the sandbox would start others there, or open an address, when they are asked. */
function textOf({ writes, guarded, ports, alone, mark: name }: Rules): string {
  const mark = name === undefined ? '' : marked(name);
  return `(version 1)
(allow default)
(deny file-write*)
${rule('allow file-write*', [...writes, '/dev'])}
${rule('deny file-write*', guarded)}
(deny network-outbound ${mark})
${ports === 'all' ? THIS_COMPUTER : openPorts(ports)}
(deny lsopen)
(deny appleevent-send)
(deny job-creation)
(deny signal)
(allow signal (target same-sandbox))
${alone ? textOfAlone(alone, mark) : ''}`;
}

/** The services of macOS that programs cannot do without, and that send nothing and tell nothing of the user. */
const SERVICES = [
  'com.apple.system.opendirectoryd.libinfo', 'com.apple.system.opendirectoryd.membership', 'com.apple.system.logger', 'com.apple.logd', 'com.apple.diagnosticd', 'com.apple.system.notification_center', 'com.apple.bsd.dirhelper', 'com.apple.trustd.agent',
];

const THIS_COMPUTER = '(allow network-outbound (remote ip "localhost:*") (literal "/private/var/run/mDNSResponder"))';
/**
 * Each by itself, which takes about four seconds to read. See “The ports of the closed sandbox” in `docs/development.md` before changing this. Everything on this computer with exceptions would be
 * short, but macOS 27 passes over about half of the exceptions, always the same ports. A later rule that closes everything does not count after it either. And it does not take thousands in one rule.
 */
const openPorts = (ports: number[]) =>
  Array.from({ length: Math.ceil(ports.length / 200) }, (_, index) => `(allow network-outbound ${ports.slice(index * 200, (index + 1) * 200).map((port) => `(remote ip "localhost:${port}")`).join(' ')})`).join('\n');

/** What lies where stays visible: without that no program finds its own folder. */
const textOfAlone = ({ closed, open, hidden, own }: NonNullable<Rules['alone']>, mark: string) => `${rule('deny file-read*', closed, mark)}
${rule('allow file-read*', open)}
${rule('deny file-read*', hidden)}
${rule('allow file-read*', own)}
(allow file-read-metadata)
(deny mach-lookup)
(allow mach-lookup ${SERVICES.map((one) => `(global-name "${one}")`).join(' ')})
(deny process-info*)
(allow process-info* (target same-sandbox))
(deny sysctl-read (sysctl-name "kern.procargs2"))
`;

/** Only what Node itself needs. The files of the plugin come over the pipe, so it does not even know where those are. */
export function sealing(program: string): string {
  const bundle = program.indexOf('.app/');
  const own = bundle === -1 ? dirname(dirname(program)) : program.slice(0, bundle + 4);
  // To find itself it looks at each folder on the way there. Of anything else it does not even know whether it exists.
  const above: string[] = [];
  for (let at = dirname(own); above.at(-1) !== at; at = dirname(at)) above.push(at);
  return `(version 1)
(deny default)
(import ${JSON.stringify('system.sb')})
(allow process-exec (literal ${JSON.stringify(program)}))
(allow file-read* (subpath ${JSON.stringify(own)}) (subpath "/System/Library") (subpath "/usr/lib"))
(allow file-read-metadata ${above.map((one) => `(literal ${JSON.stringify(one)})`).join(' ')})
(allow sysctl-read)
(deny sysctl-read (sysctl-name-prefix "kern.proc") (sysctl-name-prefix "net.") (sysctl-name "kern.uuid"))
(deny network*)
(deny process-fork)
(deny mach-lookup)
(deny lsopen)
(deny appleevent-send)
(deny job-creation)
(deny signal)
(allow signal (target self))
`;
}
