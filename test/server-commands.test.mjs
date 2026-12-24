import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const command = fileURLToPath(new URL('../bin/cstate.js', import.meta.url));
const token = 'fake-responder-token-'.repeat(3);
const hour = 3600000, start = Date.parse('2026-12-24T09:00:00.000Z');
const iso = at => new Date(at).toISOString();

// A stand-in for a cState Monitor server: on call, monitors, incidents, alerts and asks.
async function fakeServer(t, { coverDecline = false, memberId = 'alice' } = {}) {
	const requests = [];
	const state = {
		pages: { 'page-1': { id: 'page-1', title: 'Web is down', status: 'triggered', createdAt: start + hour, recipients: ['alice'] },
			'page-2': { id: 'page-2', title: 'Old', status: 'resolved', createdAt: start, recipients: [] } },
		covers: { 'cover-1': { id: 'cover-1', scheduleId: 'primary', requestedBy: 'bob', memberId: 'alice', start: iso(start + 24 * hour), end: iso(start + 30 * hour), state: 'requested' } },
		monitors: { web: { id: 'web', name: 'Website', type: 'http', url: 'https://example.com', interval: 60000 } },
		incidents: { 'db-slow': { id: 'db-slow', recordType: 'incident', title: 'Database is slow', state: 'active', severity: 'disrupted', affected: ['API'], body: 'We look into it.', summary: '', date: iso(start), revision: 3 } },
		alerts: [{ id: 'alert-1', title: 'Disk 91% full', level: 'time-sensitive', state: 'open', count: 2, createdAt: iso(start) }],
	};
	const server = http.createServer(async (req, res) => {
		const chunks = []; for await (const chunk of req) chunks.push(chunk);
		const body = chunks.length ? JSON.parse(Buffer.concat(chunks)) : null, url = new URL(req.url, 'http://localhost'), route = `${req.method} ${url.pathname}`;
		requests.push({ method: req.method, path: url.pathname, query: Object.fromEntries(url.searchParams), body, headers: req.headers });
		const send = (status, value) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(value)); };
		if (req.headers.authorization !== `Bearer ${token}`) return send(401, { error: 'Bearer authentication required.' });
		if (body !== null && req.headers['content-type'] !== 'application/json') return send(415, { error: 'Unsupported content type.' });
		let m;
		if (route === 'GET /v1/status') return send(200, { apiVersion: '1.1', principal: { id: 'riley', name: 'Riley', role: 'responder', memberId }, capabilities: { asks: true, ...(coverDecline ? { coverDecline: true } : {}) } });
		// On call
		if (route === 'GET /v1/oncall') return send(200, { members: { alice: { id: 'alice', name: 'Alice' }, bob: { id: 'bob', name: 'Bob' } },
			schedules: { primary: { id: 'primary', name: 'Primary' } }, routes: [], pages: state.pages, covers: state.covers, notifications: [],
			current: [{ scheduleId: 'primary', member: 'alice', shifts: [{ start: iso(start), end: iso(start + 24 * hour), memberId: 'alice' }, { start: iso(start + 24 * hour), end: iso(start + 48 * hour), memberId: 'bob' }] }] });
		if ((m = route.match(/^POST \/v1\/oncall\/pages\/([\w-]+)\/(acknowledge|resolve)$/))) {
			const page = state.pages[m[1]]; if (!page) return send(404, { error: 'Page not found.' });
			if (m[2] === 'acknowledge' && !(body.memberId || memberId)) return send(400, { error: 'Choose the acknowledging member.' });
			Object.assign(page, m[2] === 'acknowledge' ? { status: 'acknowledged', acknowledgedBy: body.memberId || memberId } : { status: 'resolved' });
			return send(200, page);
		}
		if (route === 'POST /v1/oncall/covers') { const cover = { ...body, id: 'cover-2', state: 'requested' }; state.covers[cover.id] = cover; return send(201, cover); }
		if ((m = route.match(/^POST \/v1\/oncall\/covers\/([\w-]+)\/(accept|decline|withdraw)$/))) {
			const cover = state.covers[m[1]]; if (!cover) return send(404, { error: 'Cover request not found.' });
			if (m[2] !== 'accept' && !coverDecline) return send(404, { error: 'Endpoint not found.' });
			cover.state = { accept: 'accepted', decline: 'declined', withdraw: 'withdrawn' }[m[2]];
			return send(200, m[2] === 'accept' ? cover : { cover });
		}
		// Monitors
		if (route === 'GET /v1/monitors') return send(200, { monitors: Object.values(state.monitors).map(x => ({ id: x.id, type: x.type, name: x.name, paused: x.enabled === false, unknown: false,
			last: x.id === 'web' ? { at: start, ok: true, latencyMs: 87 } : null })) });
		if (route === 'POST /v1/monitors') {
			const list = body.monitors || [body], added = list.filter(x => !state.monitors[x.id]);
			for (const x of added) state.monitors[x.id] = x;
			return send(201, { added: added.map(x => x.id), skipped: list.filter(x => !added.includes(x)).map(x => x.id) });
		}
		if ((m = url.pathname.match(/^\/v1\/monitors\/([\w-]+)(?:\/(\w+))?$/))) {
			const monitor = state.monitors[m[1]]; if (!monitor) return send(404, { error: 'Monitor not found.' });
			if (route.startsWith('GET') && !m[2]) return send(200, { monitor });
			if (req.method === 'PATCH') { Object.assign(monitor, body); return send(200, { monitor }); }
			if (m[2] === 'enable' || m[2] === 'disable') { monitor.enabled = m[2] === 'enable'; return send(200, { id: monitor.id, enabled: monitor.enabled }); }
			if (m[2] === 'run') return send(200, { startedAt: iso(start), checked: [monitor.id], failed: [], skipped: [] });
			if (m[2] === 'archive') { delete state.monitors[m[1]]; return send(200, { id: m[1], archived: true, historyRetained: true, incidentsUnchanged: true }); }
			if (m[2] === 'uptime') return send(200, { id: m[1], from: url.searchParams.get('from'), to: url.searchParams.get('to'), availability: 99.5, observedMs: 7 * 24 * hour,
				samples: [{ at: start, ok: true, latencyMs: 80 }, { at: start + 60000, ok: false, latencyMs: null }], last: { at: start + 60000, ok: true, latencyMs: 90 } });
			if (m[2] === 'heartbeat') return send(200, { id: m[1], url: `http://127.0.0.1/v1/heartbeats/${m[1]}/secret` });
		}
		// Incidents: writes need an Idempotency-Key, changes the revision they read.
		if (url.pathname.startsWith('/v1/incidents')) {
			if (route === 'GET /v1/incidents') return send(200, { records: Object.values(state.incidents) });
			if (req.method !== 'GET' && !/^[\w-]{1,100}$/.test(req.headers['idempotency-key'] || '')) return send(400, { error: 'Supply an Idempotency-Key.' });
			if (route === 'POST /v1/incidents') { const record = { id: body.id || 'new-1', recordType: 'incident', state: 'active', affected: [], body: '', ...body, revision: 1 }; state.incidents[record.id] = record; return send(201, { record, filePath: 'content/issues/x.md', dryRun: true }); }
			m = url.pathname.match(/^\/v1\/incidents\/([\w-]+)(\/resolve)?$/);
			const record = m && state.incidents[m[1]]; if (!record) return send(404, { error: 'Incident not found.' });
			if (req.method === 'GET') return send(200, { record });
			if (req.headers['if-match'] !== `"${record.revision}"`) return send(412, { error: 'If-Match revision is stale or missing.' });
			Object.assign(record, body, m[2] ? { state: 'completed' } : {}, { revision: record.revision + 1 });
			return send(200, { record, filePath: 'content/issues/x.md', dryRun: false });
		}
		// Alerts
		if (route === 'GET /v1/alerts') return send(200, { alerts: state.alerts.filter(a => url.searchParams.get('state') === 'all' || a.state !== 'resolved') });
		if ((m = route.match(/^POST \/v1\/alerts\/([\w-]+)\/(acknowledge|resolve)$/))) {
			const alert = state.alerts.find(a => a.id === m[1]); if (!alert) return send(404, { error: 'Alert not found.' });
			Object.assign(alert, m[2] === 'acknowledge' ? { state: 'acknowledged', acknowledgedBy: 'Riley' } : { state: 'resolved' });
			return send(200, { alert });
		}
		if ((m = route.match(/^POST \/v1\/asks\/([\w-]+)\/answer$/))) return send(200, { ask: { id: m[1], state: body.decision === 'approve' ? 'approved' : 'denied', note: body.note ?? null } });
		send(404, { error: 'Endpoint not found.' });
	});
	server.listen(0, '127.0.0.1'); await once(server, 'listening');
	t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));
	return { url: `http://127.0.0.1:${server.address().port}`, requests, state, last: () => requests.at(-1) };
}
function run(args, { url, env = {} } = {}) {
	return new Promise(resolve => {
		const child = spawn(process.execPath, [command, ...args], { env: { ...process.env, CSTATE_URL: url, CSTATE_TOKEN: token, TZ: 'UTC', ...env } });
		let stdout = '', stderr = '';
		child.stdout.on('data', chunk => { stdout += chunk; }); child.stderr.on('data', chunk => { stderr += chunk; });
		child.on('close', status => resolve({ status, stdout, stderr }));
		child.stdin.end('');
	});
}

test('oncall shows who is on call, the next shift, open pages and cover requests', async t => {
	const fake = await fakeServer(t);
	const shown = await run(['oncall'], fake);
	assert.equal(shown.status, 0, shown.stderr);
	assert.match(shown.stdout, /^Primary: Alice is on call until 2026-12-25 09:00\.\n {2}Next: Bob, 2026-12-25 09:00 to 2026-12-26 09:00\n/);
	assert.match(shown.stdout, /Open pages:\n {2}page-1 {2}triggered {2}Web is down {2}\(since 2026-12-24 10:00, to Alice\)\n/);
	assert.doesNotMatch(shown.stdout, /page-2/);
	assert.match(shown.stdout, /Cover requests:\n {2}cover-1 {2}Bob asks Alice to cover Primary, 2026-12-25 09:00 to 2026-12-25 15:00/);
	const json = await run(['oncall', '--json'], fake);
	assert.equal(JSON.parse(json.stdout).current[0].member, 'alice');
});

test('oncall ack and resolve change a page; a token without a member is told to add --member', async t => {
	const fake = await fakeServer(t, { memberId: null });
	const missing = await run(['oncall', 'ack', 'page-1'], fake);
	assert.equal(missing.status, 1); assert.match(missing.stderr, /This token has no on-call member\. Add --member <member id>\./);
	const acked = await run(['oncall', 'acknowledge', 'page-1', '--member', 'bob'], fake);
	assert.equal(acked.status, 0, acked.stderr); assert.equal(acked.stdout, 'Page page-1 is acknowledged.\n');
	assert.deepEqual(fake.last().body, { memberId: 'bob' });
	const resolved = await run(['oncall', 'resolve', 'page-1', '--json'], fake);
	assert.equal(JSON.parse(resolved.stdout).page.status, 'resolved');
	assert.equal(fake.last().path, '/v1/oncall/pages/page-1/resolve'); assert.deepEqual(fake.last().body, {});
});

test('oncall cover request fills in the only schedule and the member of the token; accept works on every server', async t => {
	const fake = await fakeServer(t);
	const requested = await run(['oncall', 'cover', 'request', '--member', 'bob', '--start', '2026-12-27T08:00', '--end', '2026-12-27T20:00Z'], fake);
	assert.equal(requested.status, 0, requested.stderr); assert.equal(requested.stdout, 'Cover cover-2 is requested. bob gets a message.\n');
	assert.deepEqual(fake.last().body, { scheduleId: 'primary', requestedBy: 'alice', memberId: 'bob', start: '2026-12-27T08:00:00.000Z', end: '2026-12-27T20:00:00.000Z' });
	const backwards = await run(['oncall', 'cover', 'request', '--member', 'bob', '--start', '2026-12-27T08:00', '--end', '2026-12-27T07:00'], fake);
	assert.equal(backwards.status, 1); assert.match(backwards.stderr, /--end must be after --start/);
	const accepted = await run(['oncall', 'cover', 'accept', 'cover-1'], fake);
	assert.equal(accepted.status, 0, accepted.stderr); assert.equal(accepted.stdout, 'Cover cover-1 is accepted.\n');
});

test('cover decline and withdraw run only when the server reports coverDecline', async t => {
	const old = await fakeServer(t);
	for (const action of ['decline', 'withdraw']) {
		const refused = await run(['oncall', 'cover', action, 'cover-1'], old);
		assert.equal(refused.status, 1); assert.match(refused.stderr, /This cState Monitor server cannot decline or withdraw a cover\. Update the server/);
		assert.equal(old.last().path, '/v1/status');
	}
	const current = await fakeServer(t, { coverDecline: true });
	const declined = await run(['oncall', 'cover', 'decline', 'cover-1'], current);
	assert.equal(declined.status, 0, declined.stderr); assert.equal(declined.stdout, 'Cover cover-1 is declined.\n');
	assert.deepEqual([current.last().method, current.last().path, current.last().body], ['POST', '/v1/oncall/covers/cover-1/decline', {}]);
	const withdrawn = await run(['oncall', 'cover', 'withdraw', 'cover-1', '--json'], current);
	assert.equal(JSON.parse(withdrawn.stdout).cover.state, 'withdrawn');
});

test('monitor --monitorbot lists, adds, edits, pauses, resumes, runs, archives and shows uptime on the server', async t => {
	const fake = await fakeServer(t);
	const listed = await run(['monitor', '--monitorbot', 'list'], fake);
	assert.equal(listed.status, 0, listed.stderr);
	assert.equal(listed.stdout, 'ID   TYPE  STATE  LAST CHECK        NAME\nweb  http  up     2026-12-24 09:00  Website\n');
	assert.equal((await run(['monitor', 'list', '--monitorbot', '--json'], fake)).stdout.includes('"monitors"'), true);

	const added = await run(['monitor', '--monitorbot', 'add', 'https://api.example.com/health', '--name', 'API health', '--every', '30', '--contains', 'ok'], fake);
	assert.equal(added.status, 0, added.stderr); assert.equal(added.stdout, 'Added api-health.\n');
	assert.deepEqual(fake.last().body, { id: 'api-health', name: 'API health', type: 'http', enabled: true, url: 'https://api.example.com/health', interval: 30000,
		assertions: [{ type: 'body', operator: 'contains', value: 'ok' }] });
	await run(['monitor', '--monitorbot', 'add', 'db.example.com:5432', '--paused'], fake);
	assert.deepEqual(fake.last().body, { id: 'db-example-com', name: 'db.example.com', type: 'tcp', enabled: false, host: 'db.example.com', portConfig: { port: 5432 } });
	const beat = await run(['monitor', '--monitorbot', 'add', '--type', 'cron', '--name', 'Nightly backup', '--every', '86400'], fake);
	assert.equal(beat.status, 0, beat.stderr); assert.match(beat.stdout, /^Added nightly-backup\.\nSend a signal to: http:\/\/127\.0\.0\.1\/v1\/heartbeats\/nightly-backup\/secret\n$/);
	const heartbeat = fake.state.monitors['nightly-backup'];
	assert.equal(heartbeat.type, 'heartbeat'); assert.equal(heartbeat.period, 86400); assert.ok(heartbeat.secret.length >= 32);
	const again = await run(['monitor', '--monitorbot', 'add', 'https://example.com', '--id', 'web'], fake);
	assert.equal(again.status, 1); assert.match(again.stdout, /Skipped web: a monitor with that id is on the server or in its archive/);

	const edited = await run(['monitor', '--monitorbot', 'edit', 'web', 'https://www.example.com', '--every', '120', '--name', 'Site'], fake);
	assert.equal(edited.status, 0, edited.stderr); assert.equal(edited.stdout, 'Monitor web is saved.\n');
	assert.deepEqual([fake.last().method, fake.last().body], ['PATCH', { name: 'Site', url: 'https://www.example.com', interval: 120000 }]);
	const nothing = await run(['monitor', '--monitorbot', 'edit', 'web'], fake);
	assert.equal(nothing.status, 1); assert.match(nothing.stderr, /Nothing to change/);

	assert.equal((await run(['monitor', '--monitorbot', 'pause', 'web'], fake)).stdout, 'Monitor web is paused.\n');
	assert.equal(fake.last().path, '/v1/monitors/web/disable');
	assert.equal((await run(['monitor', '--monitorbot', 'resume', 'web'], fake)).stdout, 'Monitor web runs again.\n');
	assert.equal(fake.last().path, '/v1/monitors/web/enable');
	const ran = await run(['monitor', '--monitorbot', 'run', 'web'], fake);
	assert.equal(ran.stdout, 'Monitor web is up (87 ms).\n');
	const uptime = await run(['monitor', '--monitorbot', 'uptime', 'web', '--days', '3'], fake);
	assert.equal(uptime.status, 0, uptime.stderr); assert.match(uptime.stdout, /^web: 99\.5% up in the last 3 days\. 2 checks, 1 failed\.\nLast check: 2026-12-24 09:01, up \(90 ms\)\n$/);
	const window = fake.requests.findLast(r => r.path === '/v1/monitors/web/uptime').query;
	assert.equal(Date.parse(window.to) - Date.parse(window.from), 3 * 24 * hour);
	assert.equal((await run(['monitor', '--monitorbot', 'archive', 'web'], fake)).stdout, 'Monitor web is archived. Its history and incidents stay.\n');
	assert.equal(fake.state.monitors.web, undefined);
});

test('monitor without --monitorbot still passes every word to the program on this computer', async t => {
	const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'cstate-monitor-'));
	t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
	const program = path.join(folder, 'cstate-monitor');
	fs.writeFileSync(program, '#!/bin/sh\necho "local: $*"\n', { mode: 0o755 });
	const local = await run(['monitor', 'invite', '--server', '--', '--monitorbot'], { env: { CSTATE_MONITOR_BIN: program } });
	assert.equal(local.status, 0, local.stderr); assert.equal(local.stdout, 'local: invite --server -- --monitorbot\n');
});

test('incident create, update and resolve go through the server with an Idempotency-Key and the revision', async t => {
	const fake = await fakeServer(t);
	const listed = await run(['incident'], fake);
	assert.equal(listed.stdout, 'ID       STATE  SEVERITY   DATE              TITLE\ndb-slow  open   disrupted  2026-12-24 09:00  Database is slow\n');
	const created = await run(['incident', 'create', 'Login fails', '--severity', 'down', '--affected', 'API, Website', '--affected', 'Mail', '--body', 'We look into it.'], fake);
	assert.equal(created.status, 0, created.stderr);
	assert.equal(created.stdout, 'Incident new-1 is published. The server is in dry run: nothing was saved, and the status page did not change.\n');
	assert.deepEqual(fake.last().body, { title: 'Login fails', severity: 'down', affected: ['API', 'Website', 'Mail'], body: 'We look into it.' });
	assert.match(fake.last().headers['idempotency-key'], /^[\w-]{36}$/);
	const wrong = await run(['incident', 'create', 'X', '--severity', 'major'], fake);
	assert.equal(wrong.status, 1); assert.match(wrong.stderr, /--severity is one of notice, disrupted, down/);

	const updated = await run(['incident', 'update', 'db-slow', 'A fix is out.', '--severity', 'notice'], fake);
	assert.equal(updated.status, 0, updated.stderr); assert.equal(updated.stdout, 'Incident db-slow is updated.\n');
	assert.equal(fake.last().headers['if-match'], '"3"');
	assert.deepEqual(fake.last().body, { body: 'We look into it.\n\nA fix is out.', severity: 'notice' });
	const resolved = await run(['incident', 'resolve', 'db-slow', 'All good now.'], fake);
	assert.equal(resolved.status, 0, resolved.stderr); assert.equal(resolved.stdout, 'Incident db-slow is resolved.\n');
	assert.deepEqual([fake.last().path, fake.last().headers['if-match'], fake.last().body], ['/v1/incidents/db-slow/resolve', '"4"', { body: 'We look into it.\n\nA fix is out.\n\nAll good now.' }]);
	assert.doesNotMatch((await run(['incident', 'list'], fake)).stdout, /db-slow/);
	assert.match((await run(['incident', 'list', '--all'], fake)).stdout, /db-slow {2}resolved/);
	assert.match((await run(['incident', 'show', 'db-slow'], fake)).stdout, /^Database is slow \(db-slow\)\nResolved, notice, since 2026-12-24 09:00\nAffected: API\n\nWe look into it\./);
});

test('alerts lists, acknowledges and resolves person alerts', async t => {
	const fake = await fakeServer(t);
	const listed = await run(['alerts'], fake);
	assert.equal(listed.status, 0, listed.stderr);
	assert.equal(listed.stdout, 'ID       STATE  LEVEL           SINCE             TITLE\nalert-1  open   time-sensitive  2026-12-24 09:00  Disk 91% full (2 times)\n');
	assert.equal(fake.last().query.state, 'open');
	assert.equal((await run(['alerts', 'ack', 'alert-1'], fake)).stdout, 'Alert alert-1 is acknowledged. The repeats and alarms stop.\n');
	assert.equal((await run(['alerts', 'done', 'alert-1'], fake)).stdout, 'Alert alert-1 is done. It leaves every inbox.\n');
	assert.equal((await run(['alerts'], fake)).stdout, 'No open alerts.\n');
	assert.equal(JSON.parse((await run(['alerts', '--all', '--json'], fake)).stdout).alerts[0].state, 'resolved');
});

test('ask answer approves or denies with a note of up to 1000 characters', async t => {
	const fake = await fakeServer(t);
	const approved = await run(['ask', 'answer', 'ask-1', '--approve', '--note', 'Go ahead, after the backup.'], fake);
	assert.equal(approved.status, 0, approved.stderr); assert.equal(approved.stdout, 'Ask ask-1 is approved. Note: Go ahead, after the backup.\n');
	assert.deepEqual(fake.last().body, { decision: 'approve', note: 'Go ahead, after the backup.' });
	const denied = await run(['ask', 'answer', 'ask-2', '--deny', '--json'], fake);
	assert.equal(JSON.parse(denied.stdout).ask.state, 'denied'); assert.deepEqual(fake.last().body, { decision: 'deny' });
	const count = fake.requests.length;
	for (const args of [['--approve', '--deny'], [], ['--deny', '--note', 'x'.repeat(1001)]]) {
		const refused = await run(['ask', 'answer', 'ask-3', ...args], fake);
		assert.equal(refused.status, 1); assert.match(refused.stderr, /Use --approve or --deny|--note is 1 to 1000 characters/);
	}
	assert.equal(fake.requests.length, count);
	// The old form keeps working.
	assert.equal((await run(['answer', 'ask-4', 'deny', '--note', 'Not on Friday.'], fake)).stdout, 'Ask ask-4 is denied. Note: Not on Friday.\n');
});
