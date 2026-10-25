import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import yaml from 'js-yaml';
import { recordTypes } from '../lib/recordTypes.js';

const command = fileURLToPath(new URL('../bin/cstate.js', import.meta.url));
const directories = [];
async function site() {
	const root = await fs.mkdtemp(path.join(os.tmpdir(), 'cstate-headless-'));
	directories.push(root);
	await fs.writeFile(path.join(root, 'config.yml'), 'params:\n  systems:\n    - name: API\n');
	return root;
}
function run(root, input, extra = []) {
	return spawnSync(process.execPath, [command, 'create', '--input', '-', '--site', root, '--json', ...extra], {
		input: typeof input === 'string' ? input : JSON.stringify(input), encoding: 'utf8', timeout: 10000,
	});
}
async function readRecord(file) {
	const text = await fs.readFile(file, 'utf8');
	return { text, data: yaml.load(/^---\n([\s\S]*?)\n---/.exec(text)[1], { schema: yaml.JSON_SCHEMA }) };
}
test.after(async () => { await Promise.all(directories.map(root => fs.rm(root, { recursive: true, force: true }))); });

test('actual CLI authors every v7 record with closed stdin, correct sections and machine-readable output', async () => {
	const root = await site();
	for (const record of recordTypes) {
		const input = { recordType: record.recordType, title: `${record.label} "$& {{date}}"`, date: '2026-05-10T14:00:00Z', affected: ['API'], body: 'Literal $& {{date}} body', severity: 'notice', pin: true, automated: true };
		const result = run(root, input);
		assert.equal(result.status, 0, result.stderr);
		const output = JSON.parse(result.stdout);
		assert.equal(path.dirname(output.path), path.join(root, 'content', record.section));
		assert.equal(output.recordType, record.recordType);
		const { text, data } = await readRecord(output.path);
		assert.equal(data.title, input.title);
		assert.equal(data.date, '2026-05-10T14:00:00.000Z');
		assert.equal(data.recordKind, record.recordKind);
		assert.equal(data.state, record.defaultState);
		assert.equal(data.automated, true);
		assert.equal(data.pin, true);
		assert.deepEqual(data.affected, ['API']);
		assert.ok(text.endsWith(input.body+'\n'));
		const repeated = run(root, input);
		assert.equal(repeated.status, 1);
		assert.match(repeated.stderr, /already exists/);
		assert.equal(await fs.readFile(output.path, 'utf8'), text);
	}
});

test('JSON files work from a different cwd and preserve historical incident resolution', async () => {
	const root = await site();
	const input = path.join(root, 'incident.json');
	await fs.writeFile(input, JSON.stringify({ title: 'Resolved outage', date: '2026-05-10T10:00:00+03:00', resolved: true, resolvedWhen: '2026-05-10T11:00:00+03:00', severity: 'down', pin: true, summary: 'Recovered', body: 'Restored.', affected: ['API'] }));
	const result = spawnSync(process.execPath, [command, 'create', '--input', input, '--site', root, '--json'], { encoding: 'utf8', timeout: 10000, cwd: os.tmpdir(), stdio: ['pipe','pipe','pipe'] });
	assert.equal(result.status, 0, result.stderr);
	const { data } = await readRecord(JSON.parse(result.stdout).path);
	assert.equal(data.resolved, true);
	assert.equal(data.resolvedWhen, '2026-05-10T08:00:00.000Z');
	assert.equal(data.date, '2026-05-10T07:00:00.000Z');
	assert.equal(data.section, 'issue');
	assert.equal(data.pin, true);
	assert.equal(data.summary, 'Recovered');
});

test('invalid automation input fails without creating content', async () => {
	const root = await site();
	for (const input of [
		'{broken', [], { title: '' }, { title: 'x', affected: ['Missing'] },
		{ title: 'x', resolved: 'false' }, { title: 'x', resolved: true },
		{ title: 'x', date: '2099-01-01T00:00:00Z' }, { title: 'x', state: 'active' },
		{ title: 'x', recordType: 'experiment', state: 'running' },
		{ title: 'x', recordType: 'experiment', severity: 'down' },
		{ title: 'x', resolvedWhen: '2026-05-10T00:00:00Z' },
		{ title: 'x', recordType: '../issues' }, { title: 'x', unexpected: true },
	]) {
		const result = run(root, input);
		assert.equal(result.status, 1, JSON.stringify(input));
		assert.equal(result.stdout, '');
		await assert.rejects(fs.access(path.join(root, 'content')));
	}
});

test('a headless caller without input gets actionable help instead of waiting for a prompt', async () => {
	const result = spawnSync(process.execPath, [command, 'create'], { input: '', encoding: 'utf8', timeout: 3000 });
	assert.equal(result.status, 1, result.stderr);
	assert.match(result.stderr, /Use cstate create --input/);
});
