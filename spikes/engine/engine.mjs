// The engine: plain Node inside the Electron binary, a local socket, SQLite from Node itself.
import { DatabaseSync } from 'node:sqlite'; import { createServer } from 'node:net'; import { writeFileSync } from 'node:fs';
const [, , dir] = process.argv; const db = new DatabaseSync(`${dir}/puffin.db`); db.exec('pragma journal_mode=wal; pragma synchronous=normal; create table if not exists event(seq integer primary key, body text)');
const add = db.prepare('insert into event(body) values(?)'); const count = () => db.prepare('select count(*) n, max(seq) last from event').get();
if (count().n === 0) setInterval(() => add.run('{"type":"text","delta":"x"}'), 2);
createServer((s) => { s.on('error', () => {}); s.on('data', () => s.write(JSON.stringify({ pid: process.pid, node: process.version, sqlite: db.prepare('select sqlite_version() v').get().v, check: db.prepare('pragma integrity_check').get().integrity_check, ...count() }) + '\n')); }).listen(`${dir}/engine.sock`, () => writeFileSync(`${dir}/ready`, '')); setTimeout(() => process.exit(), 30000);
