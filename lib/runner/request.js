// cstate-request: the only way for an agent to reach a host in a live test. It takes a small part of the options of curl.
// The hosts and the limits are fixed when the test starts. The agent cannot change them.
import fs from 'node:fs';
import path from 'node:path';

// Splits a command line the way a shell does, without running one.
export function split(line) {
	const words = []; let word = null, quote = null;
	for (let index = 0; index < line.length; index++) {
		const char = line[index];
		if (quote) { if (char === quote) quote = null; else if (char === '\\' && quote === '"' && /["\\$`]/.test(line[index + 1] || '')) word += line[++index]; else word += char; continue; }
		if (char === "'" || char === '"') { quote = char; word ??= ''; continue; }
		if (char === '\\') { if (line[index + 1] === '\n') { index++; continue; } word = (word ?? '') + (line[++index] ?? ''); continue; }
		if (/\s/.test(char)) { if (word !== null) words.push(word); word = null; continue; }
		if (/[;&|<>`$()]/.test(char)) throw new Error(`Put ${char} in quotes. Only one request at a time.`);
		word = (word ?? '') + char;
	}
	if (quote) throw new Error('A quote is not closed.'); if (word !== null) words.push(word);
	return words;
}
export function understand(words, targets) {
	const request = { method: null, headers: {}, body: undefined, show: false, url: null }, rest = [...words];
	if (/^(curl|cstate-request)$/.test(rest[0] || '')) rest.shift();
	while (rest.length) {
		let word = rest.shift(); const joined = word.match(/^(-[XHdAbe])(.+)$/s); if (joined) { word = joined[1]; rest.unshift(joined[2]); }
		const take = () => { if (!rest.length) throw new Error(`${word} needs a value.`); return rest.shift(); };
		if (['-X', '--request'].includes(word)) request.method = take().toUpperCase();
		else if (['-H', '--header'].includes(word)) { const [, key, value] = take().match(/^([\w-]+):\s*([\s\S]*)$/) || []; if (!key) throw new Error('A header looks like "Name: value".'); if (!/^(host|content-length|connection|transfer-encoding)$/i.test(key)) request.headers[key] = value; }
		else if (['-d', '--data', '--data-raw', '--data-binary', '--json'].includes(word)) { const value = take(); if (value.startsWith('@') && word !== '--data-raw') throw new Error('A request cannot send a file.'); request.body = request.body === undefined ? value : `${request.body}&${value}`; if (word === '--json') request.headers['Content-Type'] = 'application/json'; }
		else if (['-A', '--user-agent'].includes(word)) request.headers['User-Agent'] = take();
		else if (['-b', '--cookie'].includes(word)) request.headers.Cookie = take();
		else if (['-e', '--referer'].includes(word)) request.headers.Referer = take();
		else if (['-I', '--head'].includes(word)) { request.method = 'HEAD'; request.show = true; }
		else if (/^-[isSkv]+$/.test(word) || ['--include', '--silent', '--show-error', '--verbose', '--path-as-is', '--compressed'].includes(word)) { if (/^-[a-zA-Z]*[iv]|include|verbose/.test(word)) request.show = true; }
		else if (['-m', '--max-time', '--connect-timeout'].includes(word)) take();
		else if (word.startsWith('-')) throw new Error(`The option ${word} is not available here.`);
		else if (request.url) throw new Error('One address for each request.'); else request.url = word;
	}
	let url; try { url = new URL(request.url); } catch { throw new Error('Give one full address, for example https://staging.example.com/.'); }
	if (!targets.some(target => new URL(target).origin === url.origin)) throw new Error(`${url.origin} is not part of this test. Allowed: ${targets.map(target => new URL(target).origin).join(', ')}.`);
	if (url.username || url.password) throw new Error('Put a sign-in in a header, not in the address.');
	return { ...request, url: url.href, method: request.method || (request.body === undefined ? 'GET' : 'POST') };
}
export async function send(request) {
	const answer = await fetch(request.url, { method: request.method, headers: { 'User-Agent': 'cState-security-test', ...(request.body !== undefined && !Object.keys(request.headers).some(key => /^content-type$/i.test(key)) ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}), ...request.headers }, body: ['GET', 'HEAD'].includes(request.method) ? undefined : request.body, redirect: 'manual', signal: AbortSignal.timeout(20000) });
	const reader = answer.body?.getReader(), chunks = []; let size = 0;
	while (reader && size < 200000) { const { done, value } = await reader.read(); if (done) break; chunks.push(value); size += value.length; } reader?.cancel().catch(() => {});
	return { status: answer.status, head: `HTTP ${answer.status}\n${[...answer.headers].map(([key, value]) => `${key}: ${value}`).join('\n')}`, body: Buffer.concat(chunks).toString('utf8') };
}

// Makes the command in a folder that the agent can read and not change.
export function install(folder, targets, { perSecond = 5, most = 1500 } = {}) {
	fs.mkdirSync(folder, { recursive: true });
	fs.writeFileSync(path.join(folder, 'package.json'), '{"type":"module"}'); fs.copyFileSync(new URL('./request.js', import.meta.url), path.join(folder, 'request.js'));
	fs.writeFileSync(path.join(folder, 'main.js'), `import { main } from './request.js';\nmain(${JSON.stringify({ targets, pause: Math.ceil(1000 / perSecond), most })});\n`);
	const file = path.join(folder, 'cstate-request'); fs.writeFileSync(file, `#!/bin/sh\nexec '${process.execPath.replace(/'/g, `'\\''`)}' '${path.join(folder, 'main.js').replace(/'/g, `'\\''`)}' "$@"\n`, { mode: 0o755 });
	return { folder };
}
export async function main({ targets, pause, most }) {
	const count = path.join(process.env.TMPDIR || '/tmp', 'cstate-requests'); let used = 0; try { used = fs.statSync(count).size; } catch { /* the first one */ }
	try {
		if (used >= most) throw new Error(`This test may send ${most} requests, and it has sent them.`);
		const request = understand(process.argv.slice(2), targets); fs.appendFileSync(count, '.'); await new Promise(resolve => setTimeout(resolve, pause));
		const answer = await send(request); process.stdout.write((request.show ? answer.head + '\n\n' : `HTTP ${answer.status}\n`) + answer.body.slice(0, 60000) + '\n');
	} catch (error) { console.error(error.cause?.message || error.message); process.exitCode = 1; }
}
