// Loaded by hook-faults.spec.ts into the app, which gives it to the engine. There it spoils what the hook before a tool of an agent gets back, in the way
// that PUFFIN_HOOK_FAULT says. The rest of the engine and the agents are the real ones.
const { execFileSync, ...children } = require('node:child_process');
const { appendFileSync, ...files } = require('node:fs');
const { Buffer } = require('node:buffer');
const { Server } = require('node:http');
const { syncBuiltinESMExports } = require('node:module');
const process = require('node:process');
const { Readable } = require('node:stream');

const { PUFFIN_HOOK_FAULT: fault, PUFFIN_HOOK_LOG: log } = process.env;
const happened = () => appendFileSync(log, `${fault}\n`);
/** A hook can take a week, because it can wait for the user. */
const sooner = (text, of = /604800/g) => (fault === 'too late' && typeof text === 'string' ? text.replace(of, '8') : text);
/** Puffin knows its hook in Codex by the command, so only how long Codex waits. */
const WAITS = /604800(?! -)/g;

/** Codex and Antigravity: a command that asks the engine. */
const spoil = {
  'no engine': (request) => request.socket.destroy(),
  'an error': (_, response) => response.writeHead(500).end('{}'),
  empty: (_, response) => response.writeHead(200).end(),
  'not JSON': (_, response) => response.writeHead(200).end('<html>Hello</html>'),
  half: (request, response) => {
    response.writeHead(200, { 'content-length': '500' });
    response.write('{"hookSpecificOutput":{', () => request.socket.destroy());
  },
  'too late': () => {},
  'the check is killed': (request) => end(request, 'SIGKILL'),
  // It goes on, and so does this.
  'the check is told to stop': (request) => (end(request, 'SIGTERM'), GOES_ON),
};
const GOES_ON = Symbol('goes on');
/** With the shell that started it. */
function end(request, signal) {
  const of = (pid) => execFileSync('/bin/ps', ['-o', 'ppid=,command=', '-p', String(pid)], { encoding: 'utf8' }).trim();
  const curl = execFileSync('/usr/sbin/lsof', ['-nP', '-t', `-iTCP:${request.socket.remotePort}`], { encoding: 'utf8' }).split('\n').map(Number).find((pid) => pid && pid !== process.pid);
  const above = [curl];
  // The shell that started it, but not the agent.
  for (let next = parseInt(of(curl)); /^\d+\s+\S*sh\s/.test(of(next)); next = parseInt(of(next))) above.unshift(next);
  for (const pid of above) process.kill(pid, signal);
}
const { emit } = Server.prototype;
Server.prototype.emit = function (event, request, response) {
  if (event !== 'request' || !request.url.startsWith('/hook/') || !spoil[fault]) return emit.apply(this, arguments);
  const parts = [];
  request.on('data', (part) => parts.push(part));
  request.on('end', () => {
    const body = Buffer.concat(parts);
    if (body.includes('"PreToolUse"')) {
      happened();
      if (spoil[fault](request, response) !== GOES_ON) return;
    }
    const again = Object.assign(Readable.from([body]), { url: request.url, method: request.method, headers: request.headers, socket: request.socket });
    emit.call(this, 'request', again, response);
  });
  return true;
};

/** Claude: an answer over its input. */
const answers = {
  'an error': ({ request_id }) => ({ subtype: 'error', request_id, error: 'It failed.' }),
  empty: ({ request_id }) => ({ subtype: 'success', request_id }),
  'not JSON': ({ request_id }) => ({ subtype: 'success', request_id, response: 'Hello' }),
  half: ({ request_id }) => ({ subtype: 'success', request_id, response: { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'perhaps' } } }),
  'too late': () => null,
};
const tools = new Set();
const spawn = (command, args, options) => {
  if (process.type === 'browser') return children.spawn(command, command === process.execPath ? ['-r', module.filename, ...args] : args, options);
  const child = children.spawn(command, Array.isArray(args) ? args.map((one) => sooner(one, WAITS)) : args, options);
  if (!child.stdin) return child;
  let left = '';
  child.stdout?.on('data', (data) => {
    const lines = (left + data).split('\n');
    left = lines.pop();
    for (const line of lines) if (line.includes('"hook_callback"') && line.includes('"PreToolUse"')) tools.add(JSON.parse(line).request_id);
  });
  const write = child.stdin.write.bind(child.stdin);
  child.stdin.write = (data, ...more) => {
    let text = sooner(data, WAITS);
    if (fault === 'too late' && typeof text === 'string') text = text.replaceAll('"hookCallbackIds"', '"timeout":3,"hookCallbackIds"');
    if (typeof text !== 'string' || !text.includes('"control_response"') || !answers[fault]) return write(text, ...more);
    const message = JSON.parse(text);
    if (!tools.has(message.response.request_id)) return write(text, ...more);
    happened();
    const response = answers[fault](message.response);
    return response ? write(`${JSON.stringify({ ...message, response })}\n`, ...more) : true;
  };
  return child;
};
require('node:child_process').spawn = spawn;
require('node:fs').writeFileSync = (path, data, ...more) => files.writeFileSync(path, sooner(data), ...more);
syncBuiltinESMExports();
