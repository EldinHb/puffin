import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Asked, Call } from './scripted-model.ts';

interface Part {
  text?: string;
  functionResponse?: unknown;
}

/**
 * Takes the place of the model for the real `agy`, as scripted-model.ts does for `claude`. An error is
 * what the server answers instead, such as a limit that is reached.
 */
export async function scriptedAntigravity(script: (asked: Asked) => Call[] | string | null | { status: number; message: string; details?: object[] }) {
  const requests: string[] = [];
  let count = 0;
  const server = createServer((request, response) => {
    let body = '';
    request.on('data', (data: Buffer) => (body += data.toString()));
    request.on('end', () => {
      const answer = (status: number, value: object) => response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(value));
      if (!request.url?.includes('enerateContent')) return answer(200, {});
      const { contents, tools } = JSON.parse(body) as { contents: { role: string; parts: Part[] }[]; tools?: unknown[] };
      const isTitle = !tools?.length;
      if (!isTitle) requests.push(body);
      const from = contents.findLastIndex(({ role, parts }) => role === 'user' && parts.some(({ text }) => text?.includes('<USER_REQUEST>')));
      const results = contents.slice(from).flatMap(({ parts }) => parts.filter((part) => part.functionResponse)).length;
      const next = isTitle ? 'Title' : script({ results, text: JSON.stringify(contents), tools: [] });
      if (next === null) return;
      if (typeof next === 'object' && 'status' in next) return answer(next.status, { error: { code: next.status, message: next.message, status: next.details ? 'RESOURCE_EXHAUSTED' : 'X', ...(next.details && { details: next.details }) } });
      const parts = typeof next === 'string' ? next.split(/(?<= )/).map((text) => ({ text })) : next.map(({ name, input }) => ({ functionCall: { name, args: input } }));
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      parts.forEach((part, index) => {
        const isLast = index === parts.length - 1;
        const candidates = [{ content: { role: 'model', parts: [part] }, index: 0, ...(isLast && { finishReason: 'STOP' }) }];
        const usageMetadata = { promptTokenCount: 1000, cachedContentTokenCount: 400, candidatesTokenCount: 100, totalTokenCount: 1100 };
        response.write(`data: ${JSON.stringify({ candidates, usageMetadata, modelVersion: 'x', responseId: `r${count}` })}\r\n\r\n`);
      });
      count++;
      return response.end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    requests,
    address: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}

// The tools of Antigravity want whole paths. A test writes @copy for where the chat works.
export const run = (CommandLine: string, more: object = {}): Call => ({ name: 'run_command', input: { CommandLine, WaitMsBeforeAsync: 9000, toolSummary: 'Something', ...more } });
export const write = (Path: string, Content: string, more: object = {}): Call => ({ name: 'write_file', input: { Path: whole(Path), Content, Overwrite: true, ...more } });
export const edit = (Path: string, Target: string, Replacement: string): Call => ({ name: 'edit_file', input: { Path: whole(Path), Target, Replacement } });
export const read = (Path: string): Call => ({ name: 'read_file', input: { Path: whole(Path) } });
export const tool = (ServerName: string, ToolName: string, Arguments: object = {}): Call => ({ name: 'call_mcp_tool', input: { ServerName, ToolName, Arguments } });
const whole = (path: string) => (path.startsWith('/') || path.startsWith('@') ? path : `@copy/${path}`);
