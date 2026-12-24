import { spawn } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { CStateError } from '../agent/client.js';

// `cstate job <url> -- <command>`: runs a job and tells its monitor what came out: how long it ran, how much it made, and its last lines.
// A job that ends well but makes nothing is then not green. The rules are in the monitor (engine/src/engine/trust.rs in monitorbot).

const LAST = 2000;
/** The last lines of a job can hold a password. The monitor keeps them, and an alert shows one, so they go out without it. */
export const redact = text => text
	.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '')
	.replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(-----END [A-Z ]*PRIVATE KEY-----|$)/g, '[hidden]')
	.replace(/(\w+:\/\/[^\s:/@]*:)[^\s@]+@/g, '$1[hidden]@')
	.replace(/\b(authorization\s*[:=]\s*(?:bearer|basic)?\s*)\S+/gi, '$1[hidden]')
	.replace(/((?:pass(?:word|wd)?|secret|token|api[_-]?key|credential)["']?\s*[:=]\s*["']?)[^\s"',;]+/gi, '$1[hidden]')
	.replace(/\b(?:gh[pousr]_|github_pat_|sk[-_]|pk_live_|rk_live_|xox[abprs]-|AKIA|csa_|glpat-|npm_|eyJ)[\w.-]{12,}/g, '[hidden]');

/** The files of a result: how many, how big, and how old the newest one is. A folder counts its files, one level deep. */
export async function measure(target, now = Date.now()) {
	const stat = await fs.stat(target).catch(() => null);
	if (!stat) return { count: 0, size: 0 };
	const files = stat.isDirectory()
		? (await Promise.all((await fs.readdir(target, { withFileTypes: true })).filter(f => f.isFile() && !f.name.startsWith('.')).map(f => fs.stat(path.join(target, f.name)).catch(() => null)))).filter(Boolean)
		: [stat];
	if (!files.length) return { count: 0, size: 0 };
	const newest = files.reduce((a, b) => a.mtimeMs > b.mtimeMs ? a : b);
	// The size is of the newest file: a folder of old backups must not hide an empty new one.
	return { count: files.length, size: newest.size, age: Math.max(0, Math.round((now - newest.mtimeMs) / 1000)) };
}
/** The last number in the text that the pattern catches. */
export function countIn(text, pattern) {
	const found = [...text.matchAll(new RegExp(pattern, 'gim'))].at(-1);
	const number = found && Number(String(found[1] ?? found[0]).replace(/[^\d.]/g, ''));
	return Number.isFinite(number) && found ? number : undefined;
}

async function tell(url, action, body = {}) {
	for (let tries = 0; tries < 3; tries++) {
		try {
			const answer = await fetch(`${url}${action}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(10_000) });
			if (answer.ok) return true;
			if (answer.status < 500) { console.error(`cstate: the monitor refused the signal (status ${answer.status}). Look at the address.`); return false; }
		} catch { /* It is tried again. */ }
		await new Promise(done => setTimeout(done, 1000 * (tries + 1)));
	}
	// The job is more important than its monitor, so it goes on. The monitor sees that the signal is late.
	console.error('cstate: the monitor did not answer. The job is not stopped for that.');
	return false;
}

function run(command, args, { shell = false, quiet = false } = {}) {
	return new Promise(resolve => {
		let text = '';
		const child = spawn(command, args, { shell, stdio: ['inherit', 'pipe', 'pipe'] });
		for (const [from, to] of [[child.stdout, process.stdout], [child.stderr, process.stderr]]) from.on('data', chunk => { if (!quiet) to.write(chunk); text = (text + chunk).slice(-200_000); });
		const pass = signal => child.kill(signal);
		process.on('SIGINT', pass); process.on('SIGTERM', pass);
		const end = (code, extra = '') => { if (extra && !quiet) console.error(`cstate: ${extra.trim()}`); process.off('SIGINT', pass); process.off('SIGTERM', pass); resolve({ code, text: text + extra }); };
		child.on('error', error => end(127, `\n${error.message}`));
		let ended = false; const done = (code, signal) => { if (ended) return; ended = true; child.stdout.destroy(); child.stderr.destroy(); end(code ?? (signal ? 1 : 0)); };
		child.on('close', done);
		// A job can leave a program running that keeps the output open. The job itself is over.
		child.on('exit', (code, signal) => setTimeout(() => done(code, signal), 1000).unref());
	});
}

async function jobCmd(url, words, options) {
	const address = (url || '').replace(/\/+$/, '');
	if (!/^https?:\/\/[^/]+\/v1\/heartbeats\/[^/]+\/[^/]+$/.test(address)) throw new CStateError('Give the signal address of the monitor. The app shows it on the page of the monitor.');
	const keep = text => options.log === false ? undefined : redact(text).trim().slice(-LAST) || undefined;
	if (options.login.length) {
		if (words.length) throw new CStateError('--login only tests the logins. Leave the command out.');
		const bad = [];
		for (const login of options.login) if ((await run(login, [], { shell: true, quiet: true })).code !== 0) bad.push(login);
		await tell(address, bad.length ? '/fail' : '', bad.length ? { log: keep(`This login does not work: ${bad.join(', ')}. Sign in before the job runs.`) } : {});
		console.log(bad.length ? `Does not work: ${bad.join(', ')}` : `${options.login.length === 1 ? 'The login works' : 'All logins work'}.`);
		process.exitCode = bad.length ? 1 : 0;
		return;
	}
	if (!words.length) throw new CStateError('Add the command after --, such as: cstate job <url> -- ./backup.sh');
	if (options.count) try { new RegExp(options.count); } catch { throw new CStateError(`--count is not a valid pattern: ${options.count}`); }
	await tell(address, '/start');
	const from = Date.now();
	const { code, text } = await run(words[0], words.slice(1));
	const result = { seconds: Math.round((Date.now() - from) / 100) / 10, log: keep(text) };
	if (options.file) Object.assign(result, await measure(options.file));
	if (options.count) { const count = countIn(text, options.count); if (count !== undefined) result.count = count; else delete result.count; }
	await tell(address, code === 0 ? '' : '/fail', result);
	process.exitCode = code;
}

export function registerJob(program) {
	program.command('job')
		.description('Run a job and tell its monitor what came out, so "it ran but made nothing" is not green')
		.argument('[url]', 'The signal address of the monitor (default: CSTATE_JOB_URL)', undefined)
		.argument('[command...]', 'The command, after --')
		.option('--file <path>', 'The file or folder that the job makes. Its size, count and age are sent')
		.option('--count <pattern>', 'A pattern for the output that catches the number of items, such as "(\\d+) rows"')
		.option('--login <command>', 'Only test a login that the job needs, such as "gh auth status". Repeat it for more. Run it an hour before the job', (value, all) => [...all, value], [])
		.option('--no-log', 'Do not send the last lines of the output')
		.action((url, words, options) => {
			// Without an address in the words, the first word belongs to the command.
			if (!/^https?:\/\//.test(url || '') && process.env.CSTATE_JOB_URL) { words = url ? [url, ...words] : words; url = process.env.CSTATE_JOB_URL; }
			return jobCmd(url, words, options);
		});
}
