import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { checksum, pathProblem, targetDirectory } from '../lib/agent/skills.js';

const command = fileURLToPath(new URL('../bin/cstate.js', import.meta.url));
const token = 'fake-skill-token-'.repeat(3);
const runbook = '---\nname: restart-api\ndescription: Restart the API safely.\nmetadata:\n  cstate-category: incident\n  cstate-systems: api\n---\n\n# Restart the API\n';
const files = [{ path: 'SKILL.md', content: runbook }, { path: 'notes/checks.md', content: 'Check the queue depth.\n' }];

// A tiny stand-in for the MonitorBot skills endpoints. `store` maps a slug to its files.
async function fakeServer(t, store = new Map([['restart-api', files]])) {
	const requests = [];
	const summary = (slug, list) => ({ id: 0, slug, name: slug, description: 'Restart the API safely.', category: 'incident', version: 1, checksum: slug === 'tampered' ? '0'.repeat(64) : checksum(list.filter(file => typeof file.content === 'string')),
		size: 0, files_count: list.length, min_role: 'viewer', workspace_id: null, environment: 'staging', systems: ['api'], source: 'server', author: null, updated_at: '2026-12-01T00:00:00.000Z' });
	const server = http.createServer(async (req, res) => {
		const chunks = []; for await (const chunk of req) chunks.push(chunk);
		const body = chunks.length ? JSON.parse(Buffer.concat(chunks)) : null, url = new URL(req.url, 'http://localhost');
		requests.push({ method: req.method, path: url.pathname, body });
		const send = (status, value) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(value === undefined ? undefined : JSON.stringify(value)); };
		if (req.headers.authorization !== `Bearer ${token}`) return send(401, { error: 'Bearer authentication required.' });
		if (req.method === 'GET' && url.pathname === '/v1/skills') return send(200, { enabled: true, environment: 'staging', can_manage: true, skills: [...store].map(([slug, list]) => summary(slug, list)) });
		const slug = url.pathname.match(/^\/v1\/skills\/([^/]+)$/)?.[1];
		if (!slug) return send(404, { error: 'Endpoint not found.' });
		if (req.method === 'PUT') { store.set(slug, body.files); return send(200, { skill: summary(slug, body.files) }); }
		if (!store.has(slug)) return send(404, { error: 'Skill not found.' });
		if (req.method === 'DELETE') { store.delete(slug); return send(204); }
		send(200, { skill: { ...summary(slug, store.get(slug)), files: store.get(slug) } });
	});
	server.listen(0, '127.0.0.1'); await once(server, 'listening');
	t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));
	const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cstate-skills-cli-')); t.after(() => fs.rmSync(home, { recursive: true, force: true }));
	return { url: `http://127.0.0.1:${server.address().port}`, store, requests, home };
}
function run(args, { url, home, cwd } = {}) {
	return new Promise(resolve => {
		const child = spawn(process.execPath, [command, ...args], { cwd: cwd || home, env: { ...process.env, CSTATE_URL: url, CSTATE_TOKEN: token, CSTATE_AGENT: '', HOME: home } });
		let stdout = '', stderr = '';
		child.stdout.on('data', chunk => { stdout += chunk; }); child.stderr.on('data', chunk => { stderr += chunk; });
		child.on('close', status => resolve({ status, stdout, stderr }));
		child.stdin.end('');
	});
}
const tree = folder => fs.readdirSync(folder, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile()).map(entry => path.relative(folder, path.join(entry.parentPath, entry.name))).sort();

test('checksum matches the server vector; paths that leave the folder are refused', () => {
	assert.equal(checksum([{ path: 'notes/x.md', content: 'b' }, { path: 'SKILL.md', content: 'a' }]), '7ea4923650854dec8faec4e4a5fcffc587a1c194cf39237cd23436d9f4760f2e');
	for (const file of ['../x', 'a/../../x', '/etc/x', 'a\\b', '.env', 'a/.git/x', 'a//b', 'a/', 'a b', 'a/b/c/d/e', '']) assert.equal(typeof pathProblem(file), 'string', file);
	for (const file of ['SKILL.md', 'notes/x.md', 'a/b/c/d.txt', 'A_b-c.1']) assert.equal(pathProblem(file), null, file);
	const where = { home: '/home/u', cwd: '/work/app' };
	assert.deepEqual(['claude', 'codex', 'agents', 'out/skills', '/abs'].map(to => targetDirectory(to, where)), ['/home/u/.claude/skills', '/home/u/.codex/skills', '/home/u/.agents/skills', '/work/app/out/skills', '/abs']);
	assert.deepEqual(['claude', 'codex'].map(to => targetDirectory(to, { ...where, project: true })), ['/work/app/.claude/skills', '/work/app/.codex/skills']);
	assert.equal(targetDirectory(undefined, where), '/home/u/.claude/skills'); assert.throws(() => targetDirectory('out', { ...where, project: true }), /--project/);
});
test('pull writes the folder, keeps an equal folder, and refuses to overwrite changed content without --force', async t => {
	const fake = await fakeServer(t), target = path.join(fake.home, '.claude', 'skills', 'restart-api');
	const first = await run(['skills', 'pull', 'restart-api'], fake);
	assert.equal(first.status, 0, first.stderr); assert.match(first.stdout, /^Wrote .*restart-api \(2 files, checksum [0-9a-f]{12}\): SKILL\.md, notes\/checks\.md\n$/);
	assert.deepEqual(tree(target), ['SKILL.md', 'notes/checks.md']); assert.equal(fs.readFileSync(path.join(target, 'SKILL.md'), 'utf8'), runbook);
	// Equal content: nothing is written. A hidden local file does not count as a change.
	fs.writeFileSync(path.join(target, '.DS_Store'), 'x'); const before = fs.statSync(path.join(target, 'SKILL.md')).mtimeMs;
	const again = await run(['skills', 'pull', 'restart-api'], fake);
	assert.equal(again.status, 0); assert.match(again.stdout, /is up to date/); assert.equal(fs.statSync(path.join(target, 'SKILL.md')).mtimeMs, before);
	// Changed content: exit 1, nothing written, for one skill and for --all.
	fs.writeFileSync(path.join(target, 'SKILL.md'), 'my local edit'); fs.writeFileSync(path.join(target, 'mine.md'), 'keep me');
	for (const args of [['restart-api'], ['--all']]) {
		const refused = await run(['skills', 'pull', ...args], fake);
		assert.equal(refused.status, 1, args[0]); assert.match(refused.stderr, /holds other content\. Use --force/); assert.equal(refused.stdout, '');
		assert.equal(fs.readFileSync(path.join(target, 'SKILL.md'), 'utf8'), 'my local edit'); assert.equal(fs.readFileSync(path.join(target, 'mine.md'), 'utf8'), 'keep me');
	}
	const forced = await run(['skills', 'pull', 'restart-api', '--force', '--json'], fake);
	assert.equal(forced.status, 0, forced.stderr); assert.deepEqual(JSON.parse(forced.stdout).skills.map(s => [s.slug, s.status, s.path, s.files]), [['restart-api', 'written', target, ['SKILL.md', 'notes/checks.md']]]);
	assert.deepEqual(tree(target), ['SKILL.md', 'notes/checks.md']); assert.equal(fs.readFileSync(path.join(target, 'SKILL.md'), 'utf8'), runbook);
	assert.deepEqual(fs.readdirSync(path.dirname(target)), ['restart-api']);
	// Other targets: codex, agents, a directory, and the project folder.
	const project = path.join(fake.home, 'project'); fs.mkdirSync(project);
	for (const [args, folder] of [[['--to', 'codex'], path.join(fake.home, '.codex/skills')], [['--to', 'agents'], path.join(fake.home, '.agents/skills')],
		[['--to', path.join(fake.home, 'out')], path.join(fake.home, 'out')], [['--project'], path.join(project, '.claude/skills')]]) {
		const result = await run(['skills', 'pull', 'restart-api', ...args], { ...fake, cwd: project });
		assert.equal(result.status, 0, result.stderr); assert.equal(fs.readFileSync(path.join(fs.realpathSync(folder), 'restart-api', 'notes/checks.md'), 'utf8'), files[1].content);
	}
	assert.equal((await run(['skills', 'pull'], fake)).status, 1); assert.equal((await run(['skills', 'pull', 'missing'], fake)).status, 1);
});
test('pull writes nothing when the server sends a path outside the folder or a wrong checksum', async t => {
	const fake = await fakeServer(t, new Map([['evil', [{ path: 'SKILL.md', content: 'a' }, { path: '../../escape.md', content: 'x' }]], ['hidden', [{ path: 'SKILL.md', content: 'a' }, { path: '.claude/settings.json', content: '{}' }]],
		['no-text', [{ path: 'SKILL.md', content: 'a' }, { path: 'x.md' }]], ['tampered', [{ path: 'SKILL.md', content: 'a' }]]]));
	for (const [slug, message] of [['evil', /not valid/], ['hidden', /not valid/], ['no-text', /not valid/], ['tampered', /do not match its checksum/]]) {
		const result = await run(['skills', 'pull', slug, '--to', path.join(fake.home, 'out', 'skills'), '--force'], fake);
		assert.equal(result.status, 1, slug); assert.match(result.stderr, message);
	}
	assert.deepEqual(fs.readdirSync(fake.home), []);
});
test('skills list, show, push and rm talk to the documented endpoints', async t => {
	const fake = await fakeServer(t), source = path.join(fake.home, 'My Skill');
	assert.equal((await run(['skills'], fake)).stdout, `Environment: staging\nrestart-api  restart-api  incident  api  ${checksum(files).slice(0, 12)}\n`);
	assert.deepEqual(Object.keys(JSON.parse((await run(['skills', 'list', '--json'], fake)).stdout)), ['enabled', 'environment', 'can_manage', 'skills']);
	assert.equal((await run(['skills', 'show', 'restart-api'], fake)).stdout, runbook);
	fs.mkdirSync(path.join(source, 'notes'), { recursive: true }); fs.mkdirSync(path.join(source, '.git'));
	for (const file of files) fs.writeFileSync(path.join(source, file.path), file.content);
	fs.writeFileSync(path.join(source, '.DS_Store'), 'x'); fs.writeFileSync(path.join(source, '.git', 'config'), 'x');
	const unnamed = await run(['skills', 'push', source], fake); assert.equal(unnamed.status, 1); assert.match(unnamed.stderr, /--slug/);
	const pushed = await run(['skills', 'push', source, '--slug', 'db-failover'], fake);
	assert.equal(pushed.status, 0, pushed.stderr); assert.equal(pushed.stdout, `Pushed db-failover (2 files, checksum ${checksum(files).slice(0, 12)}).\n`); assert.match(pushed.stderr, /Left out \(hidden\): \.DS_Store/);
	assert.deepEqual(fake.requests.at(-1), { method: 'PUT', path: '/v1/skills/db-failover', body: { files } });
	// A symlink, a file that is not text and a folder without SKILL.md are refused before any request.
	const sent = fake.requests.length;
	fs.symlinkSync('/etc/hosts', path.join(source, 'hosts.md')); assert.match((await run(['skills', 'push', source, '--slug', 'x'], fake)).stderr, /symlink/); fs.rmSync(path.join(source, 'hosts.md'));
	fs.writeFileSync(path.join(source, 'logo.png'), Buffer.from([0x89, 0x50, 0xff])); assert.match((await run(['skills', 'push', source, '--slug', 'x'], fake)).stderr, /not UTF-8 text/);
	assert.match((await run(['skills', 'push', path.join(source, 'notes'), '--slug', 'x'], fake)).stderr, /no SKILL\.md/); assert.equal(fake.requests.length, sent);
	const removed = await run(['skills', 'rm', 'db-failover'], fake); assert.equal(removed.status, 0, removed.stderr); assert.match(removed.stdout, /Removed db-failover/);
	assert.deepEqual([fake.requests.at(-1).method, fake.requests.at(-1).path, fake.store.has('db-failover')], ['DELETE', '/v1/skills/db-failover', false]);
	assert.equal((await run(['skills', 'rm', 'db-failover'], fake)).status, 1);
});
test('mcp lists the server skills and returns SKILL.md and the other files as text', async t => {
	const fake = await fakeServer(t);
	const child = spawn(process.execPath, [command, 'mcp'], { env: { ...process.env, CSTATE_URL: fake.url, CSTATE_TOKEN: token, CSTATE_AGENT: '' } });
	t.after(() => child.kill());
	const pending = new Map(); let buffer = '';
	child.stdout.on('data', chunk => { buffer += chunk; let index; while ((index = buffer.indexOf('\n')) >= 0) { const message = JSON.parse(buffer.slice(0, index)); buffer = buffer.slice(index + 1); pending.get(message.id)?.(message); } });
	let next = 0; const call = (method, params) => new Promise(resolve => { const id = ++next; pending.set(id, resolve); child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n'); });
	await call('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'fixture-client', version: '1.0.0' } });
	child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
	const tools = (await call('tools/list', {})).result.tools.filter(tool => tool.name.includes('skill'));
	assert.deepEqual(tools.map(tool => [tool.name, tool.annotations.readOnlyHint]), [['cstate_list_skills', true], ['cstate_get_skill', true], ['cstate_search_skills', true]]);
	assert.match(tools[0].description, /BEFORE you work on a system/); assert.deepEqual(tools[1].inputSchema.required, ['slug']);
	const listed = (await call('tools/call', { name: 'cstate_list_skills', arguments: {} })).result;
	assert.deepEqual(JSON.parse(listed.content[0].text), { enabled: true, environment: 'staging',
		skills: [{ slug: 'restart-api', name: 'restart-api', description: 'Restart the API safely.', category: 'incident', systems: ['api'], checksum: checksum(files) }] });
	const loaded = (await call('tools/call', { name: 'cstate_get_skill', arguments: { slug: 'restart-api' } })).result;
	assert.deepEqual(loaded.content, [{ type: 'text', text: runbook }, { type: 'text', text: 'File: notes/checks.md\n\nCheck the queue depth.\n' }]);
	const missing = (await call('tools/call', { name: 'cstate_get_skill', arguments: { slug: 'missing' } })).result;
	assert.equal(missing.isError, true); assert.equal(missing.content[0].text, 'Error: Skill not found.');
});
