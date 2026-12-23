// One look at one program. The answer is plain numbers, or an error with a code that says what went wrong.
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { readPhp } from './php.js';

const setup = message => Object.assign(new Error(message), { code: 'SETUP' });

// A helper writes one JSON object to each connection and closes it.
function ask(file, timeout) {
	return new Promise((resolve, reject) => {
		const socket = net.connect({ path: file }); let text = '', linked = false;
		const clock = setTimeout(() => done(Object.assign(new Error('no answer'), { code: linked ? 'ESILENT' : 'ETIMEDOUT' })), timeout);
		const done = (error, value) => { clearTimeout(clock); socket.destroy(); error ? reject(error) : resolve(value); };
		socket.setEncoding('utf8');
		socket.on('connect', () => { linked = true; });
		socket.on('data', chunk => { text += chunk; if (text.length > 10000) done(setup(`${file} sent too much`)); });
		socket.on('end', () => { let data; try { data = JSON.parse(text); } catch { return done(setup(`${file} did not send JSON`)); } done(null, data); });
		socket.on('error', done);
	});
}

// Each process of the program has its own socket in the folder. The worst process counts.
async function readApp(check, { timeout = 3000 } = {}) {
	let files; try { files = fs.readdirSync(check.at).filter(name => name.endsWith('.sock')); } catch (error) { throw error.code === 'ENOENT' ? Object.assign(new Error(`${check.at} does not exist`), { code: 'ENOENT' }) : setup(`cState cannot read ${check.at} (${error.code})`); }
	const answers = await Promise.all(files.map(name => ask(path.join(check.at, name), timeout).then(data => ({ data }), error => ({ error }))));
	const wrong = answers.find(answer => answer.error && ['SETUP', 'EACCES', 'EPERM'].includes(answer.error.code)); if (wrong) throw wrong.error.code === 'SETUP' ? wrong.error : setup(`cState may not open the sockets in ${check.at}`);
	const silent = answers.filter(answer => ['ESILENT', 'ETIMEDOUT', 'EAGAIN'].includes(answer.error?.code)).length, good = answers.filter(answer => answer.data).map(answer => answer.data);
	// A socket that refuses is what a dead process left behind.
	if (!good.length && !silent) throw Object.assign(new Error(`no process answers in ${check.at}`), { code: 'ECONNREFUSED' });
	const most = key => { const values = good.map(item => item[key]).filter(value => typeof value === 'number' && Number.isFinite(value)); return values.length ? Math.max(...values) : null; };
	return { processes: good.length + silent, silent, busy: most('busy'), lag: most('lag_ms'), memory: most('memory') };
}

// Laravel writes the file itself, with queue:monitor in its scheduler. So cState starts no PHP.
function readLaravel(check, { now = Date.now() } = {}) {
	let age, rows;
	try { age = now - fs.statSync(check.at).mtimeMs; } catch (error) { throw setup(error.code === 'ENOENT' ? `${check.at} does not exist. Add queue:monitor to the scheduler of Laravel` : `cState cannot read ${check.at} (${error.code})`); }
	try { rows = JSON.parse(fs.readFileSync(check.at, 'utf8')); } catch { rows = null; }
	if (age > 5 * 60000) return { age, queues: [] };
	if (!Array.isArray(rows)) throw setup(`${check.at} has no answer of queue:monitor --json`);
	return { age, queues: rows.map(row => ({ name: String(row.queue).slice(0, 60), pending: row.pending ?? row.size ?? 0, wait: row.pending > 0 && row.oldest_pending > 0 ? Math.max(0, now / 1000 - row.oldest_pending) : 0 })) };
}

export async function look(check, options = {}) {
	try { return { ok: true, ...(check.type === 'php' ? await readPhp(check, options) : check.type === 'laravel' ? readLaravel(check, options) : await readApp(check, options)) }; }
	catch (error) {
		const code = error.code || 'SETUP';
		if (['ESILENT', 'ETIMEDOUT', 'EAGAIN'].includes(code)) return { ok: false, state: 'silent', reason: 'It does not answer within 3 seconds.' };
		if (['ECONNREFUSED', 'ECONNRESET', 'EPIPE'].includes(code) || code === 'ENOENT' && error.syscall !== 'open') return { ok: false, state: 'down', reason: 'Nothing answers at its address.' };
		return { ok: false, state: 'blind', reason: code === 'SETUP' ? `${error.message[0].toUpperCase()}${error.message.slice(1)}.` : `cState cannot look at it (${code}${error.path || error.address ? ` ${error.path || error.address}` : ''}).` };
	}
}
