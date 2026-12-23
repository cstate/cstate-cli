// Reads the status page of a PHP-FPM pool over FastCGI. No web server and no PHP code of the site is involved.
import fs from 'node:fs';
import net from 'node:net';
import { execFile } from 'node:child_process';

// A pool file is an ini file. "$pool" stands for the name of the pool.
export function readPools(file) {
	const pools = []; let pool = null;
	for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
		const head = line.match(/^\s*\[([^\]]+)\]/), pair = line.match(/^\s*([\w.]+)\s*=\s*(.*?)\s*(?:;.*)?$/);
		if (head) { pool = head[1] === 'global' ? null : { name: head[1], file }; if (pool) pools.push(pool); }
		else if (pool && pair) {
			const value = pair[2].replace(/^(["'])(.*)\1$/, '$2').replaceAll('$pool', pool.name);
			if (pair[1] === 'pm.max_children') pool.workers = Number(value);
			else if (pair[1] === 'pm.status_path') pool.path = value;
			else if (pair[1] === 'pm.status_listen') pool.status = value;
			else if (pair[1] === 'listen') pool.listen = value;
		}
	}
	return pools;
}

export function target(value) {
	if (value.startsWith('/')) return { path: value };
	const at = value.lastIndexOf(':'), host = at < 0 ? '' : value.slice(0, at).replace(/^\[|\]$/g, '');
	return { host: !host || ['0.0.0.0', '*', '::'].includes(host) ? '127.0.0.1' : host, port: Number(value.slice(at + 1)) };
}

const record = (type, body) => { const head = Buffer.alloc(8); head[0] = 1; head[1] = type; head.writeUInt16BE(1, 2); head.writeUInt16BE(body.length, 4); return Buffer.concat([head, body]); };
const size = length => { if (length < 128) return Buffer.from([length]); const long = Buffer.alloc(4); long.writeUInt32BE((length | 0x80000000) >>> 0); return long; };
const pair = ([name, value]) => Buffer.concat([size(Buffer.byteLength(name)), size(Buffer.byteLength(value)), Buffer.from(name + value)]);

export function request(address, path, { query = '', timeout = 3000 } = {}) {
	return new Promise((resolve, reject) => {
		const socket = net.connect(address); let data = Buffer.alloc(0), output = Buffer.alloc(0), linked = false;
		const clock = setTimeout(() => done(Object.assign(new Error('no answer'), { code: linked ? 'ESILENT' : 'ETIMEDOUT' })), timeout);
		const done = (error, value) => { clearTimeout(clock); socket.destroy(); error ? reject(error) : resolve(value); };
		socket.on('connect', () => {
			linked = true;
			const params = { GATEWAY_INTERFACE: 'CGI/1.1', SERVER_PROTOCOL: 'HTTP/1.1', REQUEST_METHOD: 'GET', SCRIPT_NAME: path, SCRIPT_FILENAME: path, REQUEST_URI: query ? `${path}?${query}` : path, QUERY_STRING: query, CONTENT_LENGTH: '0', REMOTE_ADDR: '127.0.0.1', SERVER_SOFTWARE: 'cstate-health' };
			socket.write(Buffer.concat([record(1, Buffer.from([0, 1, 0, 0, 0, 0, 0, 0])), record(4, Buffer.concat(Object.entries(params).map(pair))), record(4, Buffer.alloc(0)), record(5, Buffer.alloc(0))]));
		});
		socket.on('data', chunk => {
			data = Buffer.concat([data, chunk]);
			while (data.length >= 8) {
				const length = data.readUInt16BE(4), end = 8 + length + data[6]; if (data.length < end) return;
				if (data[1] === 6) output = Buffer.concat([output, data.subarray(8, 8 + length)]);
				if (data[1] === 3) return done(null, split(output.toString('utf8')));
				data = data.subarray(end);
			}
		});
		socket.on('error', done);
		socket.on('close', () => done(Object.assign(new Error('the connection closed without an answer'), { code: 'ECONNRESET' })));
	});
}
const split = text => { const at = text.search(/\r?\n\r?\n/), head = at < 0 ? text : text.slice(0, at); return { status: Number(head.match(/^Status:\s*(\d+)/im)?.[1] || 200), body: at < 0 ? '' : text.slice(at).replace(/^\r?\n\r?\n/, '') }; };

// PHP-FPM counts waiting requests only on a network socket. On a file socket its status page always says 0, so Linux gives the number.
function waitingOn(listen) {
	if (process.platform !== 'linux') return null;
	return new Promise(resolve => execFile('ss', ['-xlH', 'src', listen], { timeout: 3000, env: { ...process.env, LC_ALL: 'C' } }, (error, text) => resolve(error ? null : countWaiting(text, listen))));
}
export function countWaiting(text, listen) { const row = text.split('\n').map(line => line.trim().split(/\s+/)).find(cells => cells[1] === 'LISTEN' && cells[4] === listen); return row ? Number(row[2]) : null; }

const setup = message => Object.assign(new Error(message), { code: 'SETUP' });

export async function readPhp(check, options) {
	const pools = readPools(check.at), pool = check.pool ? pools.find(item => item.name === check.pool) : pools[0];
	if (!pool) throw setup(check.pool ? `${check.at} has no pool ${check.pool}` : `${check.at} has no pool`);
	if (!check.pool && pools.length > 1) throw setup(`${check.at} has more than one pool. Set "pool" to one of: ${pools.map(item => item.name).join(', ')}`);
	if (!pool.path) throw setup(`the status page of pool ${pool.name} is off. Add these lines to the pool and reload PHP-FPM: pm.status_path = /fpm-status and pm.status_listen = /run/php/${pool.name}-status.sock`);
	if (!pool.workers || !(pool.status || pool.listen)) throw setup(`pool ${pool.name} has no pm.max_children or no listen line`);
	const answer = await request(target(pool.status || pool.listen), pool.path, { query: 'json', ...options });
	let data; try { data = JSON.parse(answer.body); } catch { throw setup(`PHP-FPM gave no status page at ${pool.path} (${answer.status}). Reload PHP-FPM after a change of the pool file`); }
	// Without a socket of its own, the status page takes one worker of the pool.
	const own = pool.status ? 0 : 1, waiting = pool.listen?.startsWith('/') ? await waitingOn(pool.listen) : process.platform === 'linux' ? data['listen queue'] : null;
	return { workers: pool.workers, busy: Math.max(0, data['active processes'] - own), waiting, full: data['max children reached'], since: data['start time'] };
}
