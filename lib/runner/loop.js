// Asks MonitorBot for work, does it, and says how it went. MonitorBot never connects to this computer.
import { version } from '../version.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CStateError } from '../agent/client.js';
import { connection, load } from './config.js';
import { detect } from './agents.js';
import { perform, runLine } from './jobs.js';
import { run, sandboxKind, tail } from './sandbox.js';

const collector = new URL('./collector.sh', import.meta.url), program = new URL('../../package.json', import.meta.url), pause = (ms, signal) => new Promise(resolve => { const timer = setTimeout(done, ms); function done() { clearTimeout(timer); signal?.removeEventListener('abort', done); resolve(); } signal?.addEventListener('abort', done, { once: true }); if (signal?.aborted) done(); });
export { version };

export function createLink({ base, token }, fetchImpl = fetch) {
	return async (method, route, body, { timeout = 30000, signal, type = 'application/json' } = {}) => {
		let answer; try { answer = await fetchImpl(`${base}/v1/security/runner${route}`, { method, redirect: 'error', signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(timeout)]) : AbortSignal.timeout(timeout), headers: { Authorization: `Bearer ${token}`, ...(body === undefined ? {} : { 'Content-Type': type }) }, body: body === undefined ? undefined : type === 'application/json' ? JSON.stringify(body) : body }); }
		catch (error) { throw new CStateError(`MonitorBot does not answer (${error.cause?.code || error.name}).`, { unreachable: true }); }
		const data = await answer.json().catch(() => null); if (!answer.ok) throw new CStateError(answer.status === 401 ? 'MonitorBot does not accept the runner token. Create a new runner and run: cstate runner init' : data?.error || `MonitorBot answered ${answer.status}.`, { status: answer.status });
		return data;
	};
}

// The ends of timed commands, on disk.
export class State {
	constructor(file) { this.file = file; try { this.data = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { this.data = {}; } this.data.undos ||= []; this.data.news ||= []; }
	save() { fs.mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 }); fs.writeFileSync(this.file + '.new', JSON.stringify(this.data, null, 2), { mode: 0o600 }); fs.renameSync(this.file + '.new', this.file); }
	addUndo(entry) { this.data.undos.push(entry); this.save(); }
	undoOf(id) { return this.data.undos.find(entry => entry.of === id) || null; }
	dropUndo(id) { this.data.undos = this.data.undos.filter(entry => entry.of !== id); this.save(); }
}

export const offer = (config, agents) => ({ platform: process.platform, host: os.hostname(), version, sandbox: config.sandbox ? sandboxKind() : null, agents: agents.map(({ id, name, version: number, model, local }) => ({ id, name, version: number, model, local })),
	repos: config.sandbox && !sandboxKind() ? [] : config.repos.map(({ name, address, deliver, checks }) => ({ name, address, deliver, checks: checks.map(check => check.name) })), commands: config.commands.map(({ name, title, phase, params, undo, server }) => ({ name, title, phase, params: params.map(param => param.id), undo: !!undo, server })), servers: config.servers.map(server => server.name), live_tests: config.live_tests });

export async function lookAt(server, signal) {
	const answer = await run(['ssh', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', '-o', 'ClearAllForwardings=yes', '-T', '--', server.ssh, 'sh -s'], { input: fs.readFileSync(collector), minutes: 3, signal });
	if (!answer.ok || !/^v\|1$/m.test(answer.out) || !/^end\b/m.test(answer.out)) throw new Error(tail(answer.err, 300) || (answer.ended ? 'The server did not answer in 3 minutes.' : 'The report from the server is not complete.'));
	return answer.out;
}

// Changes when this program is replaced, for example by an update of the Mac app. Empty while the new files are on their way.
const programStamp = () => { try { const { mtimeMs, size } = fs.statSync(program); return `${mtimeMs}/${size}`; } catch { return ''; } };

export class Runner {
	constructor({ env = process.env, say = line => console.log(`${new Date().toISOString().slice(0, 19).replace('T', ' ')} ${line}`), fetchImpl } = {}) { this.env = env; this.say = say; this.fetchImpl = fetchImpl; this.jobs = new Map(); this.seen = new Map(); this.ending = new AbortController(); this.busy = new Set(); }
	read() {
		const config = load(this.env); this.config = config; this.agents = detect(config, this.env); this.call = createLink(connection(config, this.env), this.fetchImpl); this.state ||= new State(config.at.state); this.stamp = this.changed(); return config;
	}
	changed() { try { return fs.statSync(this.config.at.file).mtimeMs; } catch { return 0; } }
	lock() {
		const file = this.config.at.lock; try { const other = Number(fs.readFileSync(file, 'utf8')); if (other && other !== process.pid) { process.kill(other, 0); throw new CStateError(`A runner is at work already (process ${other}).`); } } catch (error) { if (error instanceof CStateError) throw error; }
		fs.writeFileSync(file, String(process.pid), { mode: 0o600 });
	}
	async hello() { const answer = await this.call('POST', '/hello', offer(this.config, this.agents), { signal: this.ending.signal }); this.greeted = Date.now(); return answer; }

	async start() {
		this.read(); this.lock(); fs.rmSync(this.config.at.work, { recursive: true, force: true });
		const beat = setInterval(() => this.beat(), 5000); this.beat();
		let wrong = 0; const started = programStamp();
		while (!this.ending.signal.aborted) {
			try {
				// The service starts the new version. A runner that a person started by hand stays as it is.
				if (this.env.CSTATE_RUNNER_SERVICE && !this.jobs.size && programStamp() && programStamp() !== started) { this.say('This program was updated. The service starts the new version.'); process.exitCode = 75; break; }
				if (this.changed() !== this.stamp) { try { this.read(); this.greeted = 0; this.say('Read the runner file again'); } catch (error) { this.stamp = this.changed(); this.say(`${error.message} The old settings stay.`); } }
				if (!this.greeted || Date.now() - this.greeted > 300000) { const answer = await this.hello(); if (!this.known) { this.known = true; this.say(`Connected as ${answer.runner.name}. Waiting for work.`); } }
				const { job } = await this.call('GET', '/jobs?wait=25', undefined, { timeout: 45000, signal: this.ending.signal }); wrong = 0;
				if (job) this.take(job);
			} catch (error) {
				if (this.ending.signal.aborted) break; if (error.status === 401) { this.say(error.message); process.exitCode = 1; break; }
				wrong++; if (wrong === 1 || wrong % 20 === 0) this.say(error.message); this.greeted = 0; await pause(Math.min(60000, 1000 * 2 ** Math.min(wrong, 6)) * (0.5 + Math.random() / 2), this.ending.signal);
			}
		}
		clearInterval(beat); await Promise.allSettled([...this.jobs.values()].map(entry => entry.done));
		try { if (Number(fs.readFileSync(this.config.at.lock, 'utf8')) === process.pid) fs.rmSync(this.config.at.lock); } catch { /* gone */ }
	}
	stop() { this.ending.abort(); for (const entry of this.jobs.values()) entry.control.abort(); }

	take(job) {
		const control = new AbortController(), entry = { control, words: 'Started', log: '' }; this.jobs.set(job.id, entry); this.say(`Job: ${job.title}`);
		const report = async () => { try { const answer = await this.call('POST', `/jobs/${job.id}`, { state: 'running', note: entry.words, log: entry.log }); if (answer.cancel) control.abort(); return !answer.cancel; } catch { return true; } };
		const timer = setInterval(report, 20000); let last = 0;
		const context = { config: this.config, agents: this.agents, state: this.state, signal: control.signal, confirm: async () => { const go = await report(); return go && !control.signal.aborted; },
			log: text => { entry.log = `${entry.log}\n${tail(text, 6000)}`.slice(-20000); }, note: words => { if (words === entry.words) return; entry.words = words; context.log(words); if (Date.now() - last > 2000) { last = Date.now(); report(); } } };
		entry.done = perform(job, context).then(async answer => {
			clearInterval(timer); this.say(`${answer.state === 'done' ? 'Done' : 'Failed'}: ${job.title}. ${answer.summary}`);
			for (let attempt = 0; attempt < 8; attempt++) { try { await this.call('POST', `/jobs/${job.id}`, { ...answer, log: entry.log }); return; } catch (error) { if (error.status && error.status < 500 && error.status !== 429) { this.say(error.message); return; } await pause(Math.min(30000, 1000 * 2 ** attempt)); } }
		}).finally(() => { clearInterval(timer); this.jobs.delete(job.id); });
	}

	// Every five seconds: end timed commands, and look at the servers whose turn it is. Neither needs MonitorBot to answer first.
	beat() {
		for (const entry of this.state.data.undos.filter(item => Date.parse(item.at) <= Date.now() && !this.busy.has(item.of))) this.end(entry);
		for (const server of this.config.servers) if (this.busy.size < 6 && !this.busy.has(server.name) && Date.now() - (this.seen.get(server.name) || 0) > server.every * 60000) this.look(server);
		if (this.state.data.news.length && !this.busy.has('news')) { this.busy.add('news'); const item = this.state.data.news[0]; this.call('POST', '/undone', item).then(() => { this.state.data.news.shift(); this.state.save(); }, () => {}).finally(() => setTimeout(() => this.busy.delete('news'), 10000).unref()); }
	}
	async end(entry) {
		this.busy.add(entry.of); this.say(`Time is up: ${entry.title}`);
		const answer = await runLine(entry.line, { minutes: entry.minutes }); entry.tries = (entry.tries || 0) + 1;
		if (answer.ok || entry.tries >= 10) { this.state.dropUndo(entry.of); this.state.data.news.push({ of: entry.of, ok: answer.ok, note: answer.ok ? '' : tail(answer.err || answer.out, 200) || `Ended with code ${answer.code}` }); }
		else { entry.at = new Date(Date.now() + 60000).toISOString(); if (entry.tries === 1) this.state.data.news.push({ of: entry.of, ok: false, note: `${tail(answer.err || answer.out, 150)} The runner tries again every minute.` }); }
		this.state.save(); this.busy.delete(entry.of);
	}
	async look(server) {
		this.busy.add(server.name); this.seen.set(server.name, Date.now());
		try { const text = await lookAt(server, this.ending.signal); await this.call('POST', `/servers/${encodeURIComponent(server.name)}`, text, { type: 'text/plain', timeout: 60000 }); if (!this.reported?.has(server.name)) { (this.reported ||= new Set()).add(server.name); this.say(`Looked at ${server.name}. Next look in ${server.every} minutes.`); } }
		catch (error) { if (!this.ending.signal.aborted) { this.say(`Could not look at ${server.name}: ${error.message}`); this.seen.set(server.name, Date.now() - server.every * 60000 + 120000); if (!error.unreachable) await this.call('POST', `/servers/${encodeURIComponent(server.name)}/error`, { message: error.message.slice(0, 300) }).catch(() => {}); } }
		finally { this.busy.delete(server.name); }
	}
}
