import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import yaml from 'js-yaml';
import create from '../lib/commands/create.js';
import draft from '../lib/commands/draft.js';
import { recordTypes } from '../lib/recordTypes.js';
import { formatDate, generateFrontmatter, generateFilename, fillTemplate, validateDate, validateEndDate, writeNewDocument } from '../lib/utils.js';

const repo = fileURLToPath(new URL('..', import.meta.url));
const fixture = JSON.parse(await fs.readFile(process.env.CSTATE_V7_FIXTURE || path.resolve(repo, '../../cstate/test/fixtures/v7-index.json'), 'utf8'));
const temporary = [];
const now = () => new Date('2026-05-10T14:00:00.000Z');
async function site() {
	const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'cstate-cli-author-'));
	temporary.push(cwd);
	await fs.writeFile(path.join(cwd, 'config.yml'), 'params:\n  systems:\n    - name: API\n');
	return cwd;
}
function queuePrompt(...answers) {
	return async () => {
		assert.ok(answers.length, 'unexpected prompt');
		return { ...answers.shift() };
	};
}
async function readPost(file) {
	const content = await fs.readFile(file, 'utf8');
	const match = /^---\n([\s\S]*?)\n---(?:\n|$)/.exec(content);
	assert.ok(match, 'document has exactly one generated YAML frontmatter block');
	return { content, data: yaml.load(match[1], { schema: yaml.JSON_SCHEMA }) };
}
test.after(async () => { await Promise.all(temporary.map((cwd) => fs.rm(cwd, { recursive: true, force: true }))); });

test('create and draft preserve every operational record type, literal values, and actual file collisions', async () => {
	const cwd = await site();
	assert.deepEqual(recordTypes.map((r) => r.recordType).sort(), [...new Set(fixture.records.map((r) => r.recordType))].sort());
	for (const record of recordTypes) {
		for (const mode of ['create', 'draft']) {
			const title = `${mode} ${record.label} "$& $' $\` {{date}}"`;
			const details = { title, state: record.defaultState, severity: 'notice', pin: true, summary: '$& and {{date}}', affected: ['API'] };
			const prompt = () => mode === 'create'
				? queuePrompt({ kind: record.recordType }, details)
				: queuePrompt({ template: record.templateName, title }, details);
			const command = mode === 'create' ? create : draft;
			const file = await command({ cwd, now, prompt: prompt() });
			const { content, data } = await readPost(file);
			assert.equal(path.dirname(file), path.join(cwd, 'content', record.section));
			assert.equal(data.title, title);
			assert.equal(data.date, now().toISOString());
			assert.equal(data.recordType, record.recordType);
			assert.equal(data.recordKind, record.recordKind);
			assert.deepEqual(data.affected, ['API']);
			assert.equal(data.section, undefined);
			assert.equal(data.resolved, undefined);
			assert.equal(data.kind, undefined);
			if (record.recordType === 'experiment') {
				assert.equal(data.severity, 'notice');
				assert.equal(data.pin, true);
				assert.equal(data.summary, '$& and {{date}}');
			}
			await assert.rejects(command({ cwd, now, prompt: prompt() }), /already exists.*No content was overwritten/);
			assert.equal(await fs.readFile(file, 'utf8'), content);
		}
	}
});

test('resolved incidents keep historical start and end instants, severity, and safe titles', async () => {
	const cwd = await site();
	const answers = { title: 'Already resolved "$&"', type: 'Downtime', date: '2026-05-09T10:00:00+03:00', resolved: true, resolvedWhen: '2026-05-09T11:00:00+03:00', severity: 'down', affected: ['API'] };
	const prompt = () => queuePrompt({ kind: 'incident' }, answers);
	const file = await create({ cwd, now, prompt: prompt() });
	const { content, data } = await readPost(file);
	assert.equal(data.date, '2026-05-09T07:00:00.000Z');
	assert.equal(data.resolvedWhen, '2026-05-09T08:00:00.000Z');
	assert.equal(data.resolved, true);
	assert.equal(data.severity, 'down');
	assert.match(content, /track "2026-05-09T07:00:00.000Z"/);
	await assert.rejects(create({ cwd, now, prompt: prompt() }), /already exists/);
	assert.equal(await fs.readFile(file, 'utf8'), content);
	assert.throws(() => generateFrontmatter({ ...answers, resolvedWhen: '2026-05-09T06:00:00Z' }, data.date), /at or after/);
	assert.throws(() => generateFrontmatter({ ...answers, resolvedWhen: undefined }, data.date), /requires a resolution time/);
	assert.throws(() => generateFrontmatter({ ...answers, resolvedWhen: '2099-01-01T00:00:00Z' }, data.date), /future resolution/);
});

test('incidents, informational posts, and all legacy templates parse and reject collisions', async () => {
	const cwd = await site();
	for (const type of ['Downtime', 'Informational']) {
		const answers = { title: `Created ${type}`, type, severity: 'down', resolved: false, affected: ['API'] };
		const command = () => create({ cwd, now, prompt: queuePrompt({ kind: 'incident' }, answers) });
		const file = await command();
		const { content, data } = await readPost(file);
		assert.equal(data.section, 'issue');
		assert.equal(data.date, now().toISOString());
		assert.equal(data.informational, type === 'Informational' ? true : undefined);
		assert.equal(data.resolvedWhen, undefined);
		await assert.rejects(command(), /already exists/);
		assert.equal(await fs.readFile(file, 'utf8'), content);
	}
	for (const template of ['Incident Post', 'Maintenance', 'Postmortem']) {
		const title = `${template} "$& $' $\`"`;
		const answerQueue = () => [
			{ template, title },
			...(template === 'Maintenance' ? [{ maintenanceStart: '2026-05-11T10:00:00+03:00', maintenanceEnd: '2026-05-11T11:00:00+03:00' }] : []),
			...(template === 'Incident Post' ? [{ severity: 'disrupted' }] : []),
			{ affected: ['API'] },
		];
		const command = () => draft({ cwd, now, prompt: queuePrompt(...answerQueue()) });
		const file = await command();
		const { content, data } = await readPost(file);
		assert.equal(data.title, title);
		assert.equal(data.date, now().toISOString());
		assert.equal(data.section, 'issue');
		assert.deepEqual(data.affected, ['API']);
		assert.equal((content.match(/^---$/gm) || []).length, 2);
		if (template === 'Maintenance') {
			assert.equal(data.informational, true);
			assert.match(content, /2026-05-11T07:00:00.000Z to 2026-05-11T08:00:00.000Z/);
			assert.equal((content.match(/{{< track/g) || []).length, 1);
		}
		await assert.rejects(command(), /already exists/);
		assert.equal(await fs.readFile(file, 'utf8'), content);
	}
	await assert.rejects(draft({ cwd, now, prompt: queuePrompt({ template: 'Maintenance', title: 'Invalid window' }, { maintenanceStart: '2026-05-11T11:00:00+03:00', maintenanceEnd: '2026-05-11T10:00:00+03:00' }) }), /at or after/);
});

test('exclusive filesystem creation also prevents races and different titles with colliding slugs', async () => {
	const cwd = await site();
	const sameSlug = generateFilename('API status!', now());
	assert.equal(sameSlug, generateFilename('API status?', now()));
	const file = path.join(cwd, 'content', 'issues', sameSlug);
	const results = await Promise.allSettled([writeNewDocument(file, 'original'), writeNewDocument(file, 'other')]);
	assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
	assert.equal(results.filter((r) => r.status === 'rejected').length, 1);
	const existing = await fs.readFile(file, 'utf8');
	await assert.rejects(writeNewDocument(file, 'overwrite'), /already exists/);
	assert.equal(await fs.readFile(file, 'utf8'), existing);
});

test('local input, offset input, UTC filenames, and DST validation agree across timezones', () => {
	const script = `import {formatDate,generateFilename,validateDate,validateEndDate} from './lib/utils.js'; console.log(JSON.stringify({local:formatDate('2026-05-09 09:00:00'), offset:formatDate('2026-05-09T09:00:00+03:00'), filename:generateFilename('API', '2026-05-09T01:00:00+03:00'), gap:validateDate('2026-03-29 03:30:00'), invalid:validateDate('2026-02-30 09:00:00'), end:validateEndDate('2026-05-09 08:00:00','2026-05-09 09:00:00')}));`;
	for (const [timezone, expected] of [['UTC', '2026-05-09T09:00:00.000Z'], ['Europe/Vilnius', '2026-05-09T06:00:00.000Z']]) {
		const result = spawnSync(process.execPath, ['--input-type=module', '-e', script], { cwd: repo, encoding: 'utf8', env: { ...process.env, TZ: timezone } });
		assert.equal(result.status, 0, result.stderr);
		const parsed = JSON.parse(result.stdout);
		assert.equal(parsed.local, expected);
		assert.equal(parsed.offset, '2026-05-09T06:00:00.000Z');
		assert.equal(parsed.filename, '2026_05_08_api.md');
		assert.notEqual(parsed.invalid, true);
		assert.notEqual(parsed.end, true);
		assert.equal(parsed.gap === true, timezone === 'UTC');
	}
	assert.throws(() => formatDate('2026-05-09T09:00:00'), /explicit offset/);
	assert.notEqual(validateDate(''), true);
	assert.notEqual(validateEndDate('2026-05-08T00:00:00Z', '2026-05-09T00:00:00Z'), true);
});

test('template substitutions preserve literal replacement tokens and inserted placeholders', () => {
	const literal = '$& $\' $` $$ {{date}}';
	assert.equal(fillTemplate('{{title}} {{date}} {{title}}', { title: literal, date: 'UTC' }), `${literal} UTC ${literal}`);
});

test('actual CLI entrypoint exits nonzero for both create and draft collisions', async () => {
	const cwd = await site();
	const fixedNow = now().toISOString();
	const filename = generateFilename('Existing document', now());
	const file = path.join(cwd, 'content', 'issues', filename);
	await writeNewDocument(file, 'existing history');
	for (const command of ['create', 'draft']) {
		const answers = command === 'create'
			? [{ kind: 'incident' }, { title: 'Existing document', type: 'Downtime', date: fixedNow, affected: ['API'], severity: 'down' }]
			: [{ template: 'Incident Post', title: 'Existing document' }, { severity: 'down' }, { affected: ['API'] }];
		const script = `import inquirer from ${JSON.stringify(import.meta.resolve('inquirer'))}; const answers=${JSON.stringify(answers)};inquirer.prompt=async()=>answers.shift();Object.defineProperty(process.stdin,'isTTY',{value:true});const RealDate=Date;globalThis.Date=class extends RealDate{constructor(...args){super(...(args.length?args:[${JSON.stringify(fixedNow)}]));}static now(){return new RealDate(${JSON.stringify(fixedNow)}).getTime();}};process.argv=['node',${JSON.stringify(path.join(repo, 'bin/cstate.js'))},${JSON.stringify(command)}];await import(${JSON.stringify(new URL('../bin/cstate.js', import.meta.url).href)});`;
		const result = spawnSync(process.execPath, ['--input-type=module', '-e', script], { cwd, encoding: 'utf8' });
		assert.equal(result.status, 1, result.stderr);
		assert.match(result.stderr, /already exists.*No content was overwritten/);
		assert.equal(await fs.readFile(file, 'utf8'), 'existing history');
	}
});
