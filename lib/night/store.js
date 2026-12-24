// The runs of the night: one folder for each run, with one JSON file. The Mac app reads the same files.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';

export const home = (env = process.env) => env.CSTATE_NIGHT_HOME || path.join(os.homedir(), '.cstate', 'night');
export const folderOf = (id, env) => { if (!/^[a-z0-9-]{4,60}$/.test(id)) throw new Error('This run does not exist.'); return path.join(home(env), id); };
const file = (id, env) => path.join(folderOf(id, env), 'run.json');

/** The states that need nobody, and the ones where the program still works. */
export const live = ['working', 'waiting', 'limit'];

export function read(id, env) { try { return JSON.parse(fs.readFileSync(file(id, env), 'utf8')); } catch { return null; } }
export function write(run, env) {
	const target = file(run.id, env); fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
	fs.writeFileSync(`${target}.${process.pid}`, JSON.stringify({ ...run, updated_at: new Date().toISOString() }, null, '\t'), { mode: 0o600 }); fs.renameSync(`${target}.${process.pid}`, target);
	return run;
}
// People write answers and stops in files of their own, so they never meet the writes of the run.
export function leave(id, name, value, env) { if (!read(id, env)) throw new Error('This run does not exist.'); const target = path.join(folderOf(id, env), name); fs.writeFileSync(`${target}.part`, JSON.stringify(value), { mode: 0o600 }); fs.renameSync(`${target}.part`, target); }
export function answers(id, env) {
	const found = {}; for (const name of fs.readdirSync(folderOf(id, env))) { const match = name.match(/^answer-(q\d+)\.json$/); if (match) try { found[match[1]] = JSON.parse(fs.readFileSync(path.join(folderOf(id, env), name), 'utf8')); } catch { /* It is read again soon. */ } }
	return found;
}
export const stopped = (id, env) => fs.existsSync(path.join(folderOf(id, env), 'stop.json'));

export const alive = pid => { try { process.kill(pid, 0); return true; } catch (error) { return error.code === 'EPERM'; } };
/** A run whose program is gone did not end well. It says so, and never looks as if it still works. */
export function settle(run, env) {
	if (!run || !live.includes(run.state) || !run.pid || alive(run.pid)) return run;
	return write({ ...run, state: 'stopped', reason: 'The computer or the program stopped in the middle. Start it again: it goes on from the last checkpoint.', ended_at: run.updated_at }, env);
}
export function list(env) {
	let names = []; try { names = fs.readdirSync(home(env)); } catch { /* There was no run yet. */ }
	return names.filter(name => /^[a-z0-9-]{4,60}$/.test(name)).map(name => settle(read(name, env), env)).filter(Boolean).sort((a, b) => b.started_at.localeCompare(a.started_at));
}
export const newId = (now = new Date()) => `${now.toISOString().slice(0, 10)}-${randomBytes(3).toString('hex')}`;
