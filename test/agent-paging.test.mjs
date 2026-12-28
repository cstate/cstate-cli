import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import os from 'node:os';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { catalog } from '../lib/commands/mcp.js';

const command = fileURLToPath(new URL('../bin/cstate.js', import.meta.url));
const token = 'fake-agent-token-'.repeat(3);
// Without an address the command looks for the monitors of this computer. A test must not find the real ones.
const nowhere = { CSTATE_MONITOR_DATA: '/nonexistent/cstate' };

// A tiny stand-in for MonitorBot: asks with long-poll, pages and status. `script` decides how an ask ends.
async function fakeServer(t, script = () => ({ after: 100, state: 'approved', note: 'ok' })) {
	const asks = new Map(), requests = [];
	const server = http.createServer(async (req, res) => {
		const chunks = []; for await (const chunk of req) chunks.push(chunk);
		const body = chunks.length ? JSON.parse(Buffer.concat(chunks)) : null, url = new URL(req.url, 'http://localhost');
		requests.push({ method: req.method, path: url.pathname, body, authorization: req.headers.authorization });
		const send = (status, value) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(value)); };
		if (req.headers.authorization !== `Bearer ${token}`) return send(401, { error: 'Bearer authentication required.' });
		if (req.method === 'GET' && url.pathname === '/v1/status') return send(200, { apiVersion: '1.1', dryRun: true, running: false,
			lastRun: { finishedAt: '2026-12-01T00:00:00.000Z', checked: ['api', 'web'], failed: ['web'], skipped: [] }, principal: { id: 'agent', name: 'Agent', role: 'agent' } });
		if (req.method === 'POST' && url.pathname === '/v1/pages') return send(201, { page: { id: 'page-1', title: body.title, status: 'triggered', recipients: ['alice'] } });
		if (req.method === 'POST' && url.pathname === '/v1/asks') {
			const ask = { id: `ask-${asks.size + 1}`, title: body.title, detail: body.detail ?? null, agent: body.agent ?? null, device: body.device ?? null, kind: body.kind ?? 'approval',
				state: 'pending', createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + (body.expiresIn ?? 3600) * 1000).toISOString(), answeredAt: null, answeredBy: null, note: null };
			const plan = script(body); asks.set(ask.id, ask);
			if (plan) setTimeout(() => Object.assign(ask, { state: plan.state, note: plan.note ?? null, answeredBy: plan.state === 'expired' ? null : 'Riley', answeredAt: plan.state === 'expired' ? null : new Date().toISOString() }), plan.after);
			return send(201, { ask: { ...ask } });
		}
		if (req.method === 'GET' && url.pathname === '/v1/asks') return send(200, { asks: [...asks.values()].filter(a => url.searchParams.get('state') === 'all' || a.state === 'pending').reverse() });
		const match = url.pathname.match(/^\/v1\/asks\/([\w-]+)(\/answer)?$/), ask = match && asks.get(match[1]);
		if (!ask) return send(404, { error: 'Ask not found.' });
		if (match[2]) {
			if (ask.state !== 'pending') return send(409, { error: `Ask is already ${ask.state}.` });
			Object.assign(ask, { state: body.decision === 'approve' ? 'approved' : 'denied', note: body.note ?? null, answeredBy: 'Riley', answeredAt: new Date().toISOString() });
			return send(200, { ask });
		}
		const until = Date.now() + Number(url.searchParams.get('wait') || 0) * 1000;
		while (ask.state === 'pending' && Date.now() < until && !res.destroyed) await new Promise(resolve => setTimeout(resolve, 20));
		send(200, { ask });
	});
	server.listen(0, '127.0.0.1'); await once(server, 'listening');
	t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));
	return { url: `http://127.0.0.1:${server.address().port}`, asks, requests };
}
function run(args, { url, input, env = {} } = {}) {
	return new Promise(resolve => {
		const child = spawn(process.execPath, [command, ...args], { env: { ...process.env, ...nowhere, CSTATE_URL: url, CSTATE_TOKEN: token, CSTATE_AGENT: '', ...env } });
		let stdout = '', stderr = '';
		child.stdout.on('data', chunk => { stdout += chunk; }); child.stderr.on('data', chunk => { stderr += chunk; });
		child.on('close', status => resolve({ status, stdout, stderr }));
		child.stdin.end(input ?? '');
	});
}

test('ask --wait exits 0 on approve, 2 on deny, 3 on expired or timeout, and prints the note', async t => {
	const plans = { Approve: { after: 100, state: 'approved', note: 'go ahead' }, Deny: { after: 100, state: 'denied', note: 'not on Friday' }, Expire: { after: 100, state: 'expired' }, Silent: null };
	const fake = await fakeServer(t, body => plans[body.title]);
	const approved = await run(['ask', 'Approve', '--detail', 'git push origin main', '--agent', 'Claude Code', '--wait', '30'], fake);
	assert.equal(approved.status, 0, approved.stderr); assert.match(approved.stdout, /Approved by Riley\.\nNote: go ahead/);
	assert.deepEqual(fake.requests[0].body, { title: 'Approve', kind: 'approval', agent: 'Claude Code', device: os.hostname(), detail: 'git push origin main', expiresIn: 30 });
	const denied = await run(['ask', 'Deny', '--wait', '30'], fake);
	assert.equal(denied.status, 2); assert.match(denied.stdout, /Denied by Riley\.\nNote: not on Friday/);
	const expired = await run(['ask', 'Expire', '--wait', '30', '--json'], fake);
	assert.equal(expired.status, 3); assert.equal(JSON.parse(expired.stdout).decision, 'expired');
	const started = Date.now(), silent = await run(['ask', 'Silent', '--wait', '1', '--json'], fake);
	assert.equal(silent.status, 3); assert.equal(JSON.parse(silent.stdout).decision, 'timeout'); assert.ok(Date.now() - started < 10000);
	// --wait before the title, and JSON output with the decision and the full ask.
	const json = await run(['ask', '--wait', 'Approve', '--kind', 'question', '--json'], fake);
	assert.equal(json.status, 0); const parsed = JSON.parse(json.stdout);
	assert.deepEqual([parsed.decision, parsed.note, parsed.ask.state, parsed.ask.kind], ['approved', 'go ahead', 'approved', 'question']);
	assert.equal(fake.requests.findLast(r => r.method === 'POST').body.expiresIn, 600);
	// Without --wait the command returns at once and leaves the ask pending.
	const created = await run(['ask', 'Silent'], fake);
	assert.equal(created.status, 0); assert.match(created.stdout, /^Ask ask-\d+ is pending/);
	assert.equal(fake.requests.findLast(r => r.method === 'POST').body.expiresIn, undefined);
});
test('configuration and server failures exit 1 and never look like an approval', async t => {
	const fake = await fakeServer(t);
	for (const [args, options, message] of [
		[['ask', 'x', '--wait', '5'], { url: '' }, /CSTATE_URL/],
		[['ask', 'x', '--wait', '5'], { url: fake.url, env: { CSTATE_TOKEN: '' } }, /CSTATE_TOKEN/],
		[['ask', 'x', '--wait', '5'], { url: 'http://example.test' }, /HTTPS/],
		[['ask', 'x', '--wait', '5'], { url: fake.url, env: { CSTATE_TOKEN: 'wrong-token' } }, /Bearer authentication required/],
		[['ask', 'x', '--wait', '5'], { url: 'http://127.0.0.1:9' }, /unreachable/],
		[['ask', 'x', '--kind', 'other'], fake, /approval or question/],
		[['ask', 'x', '--wait', '0'], fake, /--wait/],
		[['answer', 'missing', 'approve'], fake, /Ask not found/],
		[['answer', 'ask-1', 'maybe'], fake, /approve or deny/],
	]) {
		const result = await run(args, options);
		assert.equal(result.status, 1, args.join(' ')); assert.match(result.stderr, message); assert.equal(result.stdout, '');
	}
	// Flags replace the environment.
	const flagged = await run(['status', '--url', fake.url, '--token', token, '--json'], { url: '', env: { CSTATE_TOKEN: '' } });
	assert.equal(flagged.status, 0, flagged.stderr); assert.equal(JSON.parse(flagged.stdout).apiVersion, '1.1');
});
test('asks, answer, page and status talk to the documented endpoints', async t => {
	const fake = await fakeServer(t, () => null);
	await run(['ask', 'Push to main'], fake);
	const listed = await run(['asks', '--json'], fake); assert.equal(JSON.parse(listed.stdout).asks[0].title, 'Push to main');
	assert.match((await run(['asks'], fake)).stdout, /^ask-1 {2}pending {2}approval {2}Push to main/);
	const answered = await run(['answer', 'ask-1', 'deny', '--note', 'no'], fake);
	assert.equal(answered.status, 0); assert.match(answered.stdout, /Ask ask-1 is denied/);
	assert.deepEqual(fake.requests.at(-1), { method: 'POST', path: '/v1/asks/ask-1/answer', body: { decision: 'deny', note: 'no' }, authorization: `Bearer ${token}` });
	assert.equal((await run(['answer', 'ask-1', 'approve'], fake)).status, 1);
	assert.match((await run(['asks'], fake)).stdout, /No pending asks/); assert.match((await run(['asks', '--all'], fake)).stdout, /denied.*note: no/);
	const page = await run(['page', 'Disk full', '--detail', '/var is at 99%'], fake);
	assert.equal(page.status, 0); assert.match(page.stdout, /Page page-1 is triggered\. Recipients: alice/);
	assert.deepEqual(fake.requests.at(-1).body, { title: 'Disk full', agent: 'cstate-cli', detail: '/var is at 99%' });
	const status = await run(['status'], fake);
	assert.match(status.stdout, /Signed in as: Agent \(agent\)\nMode: dry run.*\nChecks: idle\nLast run: 2026-12-01T00:00:00.000Z, 2 checked, 1 failed, 0 skipped\nFailed: web/);
});
test('claude-code hook maps the permission request to allow or deny and falls through without a human answer', async t => {
	const plans = { approve: { after: 100, state: 'approved', note: 'fine' }, deny: { after: 100, state: 'denied', note: 'use a PR' }, expire: { after: 100, state: 'expired' } };
	const fake = await fakeServer(t, body => plans[body.detail.match(/# (\w+)/)?.[1]]);
	const stdin = (command, extra = {}) => JSON.stringify({ session_id: 'abc123', transcript_path: '/tmp/t.jsonl', cwd: '/home/user/project', permission_mode: 'default',
		hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_input: { command, description: 'Fixture' }, permission_suggestions: [], ...extra });
	const allowed = await run(['hook', 'claude-code'], { ...fake, input: stdin('git push origin main # approve') });
	assert.equal(allowed.status, 0, allowed.stderr);
	assert.deepEqual(JSON.parse(allowed.stdout), { hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'allow' } } });
	const posted = fake.requests[0].body;
	assert.deepEqual([posted.title, posted.agent, posted.device, posted.kind, posted.expiresIn], ['Bash: git push origin main # approve', 'Claude Code', os.hostname(), 'approval', 300]);
	assert.equal(posted.detail, 'cwd: /home/user/project\ngit push origin main # approve');
	const denied = await run(['hook', 'claude-code'], { ...fake, input: stdin('git push --force # deny') });
	assert.equal(denied.status, 0);
	assert.deepEqual(JSON.parse(denied.stdout), { hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'deny',
		message: 'Denied in cState by Riley. Note: "use a PR". This denial is final. Do not retry the action or work around it.' } } });
	// PreToolUse uses its own decision fields.
	const pre = await run(['hook', 'claude-code'], { ...fake, input: stdin('rm -rf build # deny', { hook_event_name: 'PreToolUse', tool_use_id: 'toolu_01' }) });
	const preOutput = JSON.parse(pre.stdout).hookSpecificOutput;
	assert.deepEqual([preOutput.hookEventName, preOutput.permissionDecision], ['PreToolUse', 'deny']); assert.match(preOutput.permissionDecisionReason, /use a PR/);
	// No decision: expired, timeout, unreachable server, missing configuration, broken stdin. Exit 0 with empty stdout.
	for (const [input, options, args] of [
		[stdin('deploy # expire'), fake, []],
		[stdin('deploy # silent'), fake, ['--wait', '1']],
		[stdin('deploy # approve'), { url: 'http://127.0.0.1:9' }, []],
		[stdin('deploy # approve'), { url: '' }, []],
		[stdin('deploy # approve'), { url: fake.url, env: { CSTATE_TOKEN: 'wrong-token' } }, []],
		['not json', fake, []],
		[stdin('deploy # approve', { hook_event_name: 'PostToolUse' }), fake, []],
	]) {
		const result = await run(['hook', 'claude-code', ...args], { ...options, input });
		assert.equal(result.status, 0, result.stderr); assert.equal(result.stdout, '', input);
	}
	// --match limits the hook; a command outside the pattern creates no ask.
	const before = fake.asks.size;
	const skipped = await run(['hook', 'claude-code', '--match', '^Bash .*(git push|rm -rf)'], { ...fake, input: stdin('npm test # approve') });
	assert.equal(skipped.status, 0); assert.equal(skipped.stdout, ''); assert.equal(fake.asks.size, before);
	const matched = await run(['hook', 'claude-code', '--match', '^Bash .*(git push|rm -rf)'], { ...fake, input: stdin('git push # approve') });
	assert.equal(JSON.parse(matched.stdout).hookSpecificOutput.decision.behavior, 'allow');
	const other = await run(['hook', 'claude-code', '--match', '^Bash '], { ...fake, input: stdin('', { tool_name: 'Write', tool_input: { file_path: '/etc/hosts', content: '# approve' } }) });
	assert.equal(other.stdout, ''); assert.equal(fake.asks.size, before + 1);
	assert.equal((await run(['hook', 'claude-code', '--match', '('], { ...fake, input: stdin('x') })).status, 1);
});
test('mcp lists the tools of the catalog over stdio and returns the human decision', async t => {
	const fake = await fakeServer(t, body => ({ after: 100, state: body.title === 'Drop table' ? 'denied' : 'approved', note: 'checked' }));
	const child = spawn(process.execPath, [command, 'mcp'], { env: { ...process.env, ...nowhere, CSTATE_URL: fake.url, CSTATE_TOKEN: token, CSTATE_AGENT: '' } });
	t.after(() => child.kill());
	const pending = new Map(); let buffer = '';
	child.stdout.on('data', chunk => { buffer += chunk; let index; while ((index = buffer.indexOf('\n')) >= 0) { const message = JSON.parse(buffer.slice(0, index)); buffer = buffer.slice(index + 1); pending.get(message.id)?.(message); } });
	let next = 0; const call = (method, params) => new Promise(resolve => { const id = ++next; pending.set(id, resolve); child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n'); });
	const init = await call('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'fixture-client', version: '1.0.0' } });
	assert.equal(init.result.serverInfo.name, 'cstate');
	child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
	const tools = (await call('tools/list', {})).result.tools;
	assert.deepEqual(tools.map(tool => tool.name), catalog.tools.filter(tool => tool.doors.includes('local')).map(tool => tool.name));
	for (const tool of tools) { assert.ok(tool.annotations.title && ['readOnlyHint', 'destructiveHint', 'openWorldHint'].every(hint => typeof tool.annotations[hint] === 'boolean'), tool.name); assert.ok(tool.name.length <= 64); }
	assert.deepEqual(tools.find(tool => tool.name === 'cstate_ask_approval').inputSchema.required, ['title']);
	// A description says what a tool does. The advice for the agent is in the instructions of the server.
	assert.match(init.result.instructions, /ask with cstate_ask_approval/);
	const result = async (name, args) => { const response = await call('tools/call', { name, arguments: args }); return { ...response.result, data: response.result.isError ? null : JSON.parse(response.result.content[0].text) }; };
	const approved = await result('cstate_ask_approval', { title: 'Push to main', detail: 'git push', wait_seconds: 30 });
	assert.deepEqual([approved.data.decision, approved.data.note, approved.data.answeredBy], ['approved', 'checked', 'Riley']);
	assert.deepEqual(fake.requests.find(r => r.method === 'POST').body, { title: 'Push to main', kind: 'approval', agent: 'fixture-client', device: os.hostname(), expiresIn: 30, detail: 'git push' });
	const denied = await result('cstate_ask_approval', { title: 'Drop table' });
	assert.equal(denied.data.decision, 'denied'); assert.match(denied.data.instruction, /Do not do the action/);
	assert.deepEqual((await result('cstate_page_oncall', { title: 'Disk full' })).data, { pageId: 'page-1', status: 'triggered', recipients: ['alice'] });
	assert.equal((await result('cstate_status', {})).data.lastRun.failed[0], 'web');
	assert.equal((await result('cstate_list_asks', { state: 'all' })).data.asks.length, 2);
});
