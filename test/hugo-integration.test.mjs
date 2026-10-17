import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import create from '../lib/commands/create.js';
import draft from '../lib/commands/draft.js';
import { recordTypes } from '../lib/recordTypes.js';

const repo = fileURLToPath(new URL('..', import.meta.url));
const fixturePath = process.env.CSTATE_V7_FIXTURE || path.resolve(repo, '../../cstate/test/fixtures/v7-index.json');
const theme = process.env.CSTATE_THEME_DIR || path.resolve(path.dirname(fixturePath), '../..');
const hugo = spawnSync('hugo', ['version'], { encoding: 'utf8' });
const unavailable = hugo.error || hugo.status !== 0;
if (process.env.CSTATE_REQUIRE_HUGO === '1' && unavailable) throw new Error('The integration gate requires Hugo on PATH.');
function prompt(...answers) { return async () => ({ ...answers.shift() }); }
const now = () => new Date('2026-05-10T12:00:00Z');
async function allJson(directory) {
	const result = [];
	for (const file of await fs.readdir(directory, { withFileTypes: true })) {
		const filename = path.join(directory, file.name);
		if (file.isDirectory()) result.push(...await allJson(filename));
		else if (file.name.endsWith('.json')) result.push(JSON.parse(await fs.readFile(filename, 'utf8')));
	}
	return result;
}

test('real CLI-authored incidents, all records, and legacy templates build into valid Hugo APIs', { skip: unavailable ? 'Hugo is not installed; CI requires this gate.' : false }, async () => {
	const root = await fs.mkdtemp(path.join(os.tmpdir(), 'cstate-cli-site-'));
	const cwd = path.join(root, 'site');
	const output = path.join(root, 'public');
	try {
		await fs.cp(path.join(theme, 'exampleSite'), cwd, { recursive: true });
		await fs.rm(path.join(cwd, 'content'), { recursive: true, force: true });
		for (const record of recordTypes) {
			const title = `CLI ${record.label} "$&"`;
			await create({ cwd, now, prompt: prompt({ kind: record.recordType }, { title, affected: ['API'], state: record.defaultState, severity: 'notice', pin: false }) });
			await draft({ cwd, now, prompt: prompt({ template: record.templateName, title: `Draft ${title}` }, { affected: ['API'], state: record.defaultState, severity: 'notice', pin: false }) });
		}
		const incidentTitle = 'Historical incident "$&"';
		await create({ cwd, now, prompt: prompt({ kind: 'incident' }, { title: incidentTitle, type: 'Downtime', resolved: true, date: '2026-05-09T10:00:00+03:00', resolvedWhen: '2026-05-09T11:00:00+03:00', severity: 'down', affected: ['API'] }) });
		await create({ cwd, now, prompt: prompt({ kind: 'incident' }, { title: 'Informational "$&"', type: 'Informational' }) });
		await draft({ cwd, now, prompt: prompt({ template: 'Incident Post', title: 'Draft incident "$&"' }, { severity: 'down' }, { affected: ['API'] }) });
		await draft({ cwd, now, prompt: prompt({ template: 'Maintenance', title: 'Maintenance "$&"' }, { maintenanceStart: '2026-05-10T14:00:00+03:00', maintenanceEnd: '2026-05-10T15:00:00+03:00' }, { affected: ['API'] }) });
		await draft({ cwd, now, prompt: prompt({ template: 'Postmortem', title: 'Postmortem "$&"' }, { affected: ['API'] }) });
		const built = spawnSync(process.execPath, [path.join(repo, 'bin/cstate.js'), 'build', '--source', cwd, '--themesDir', path.dirname(theme), '--theme', path.basename(theme), '--destination', output, '--baseURL', 'https://status.example/subdirectory/', '--noBuildLock'], { cwd, encoding: 'utf8' });
		assert.equal(built.status, 0, `${built.stdout}\n${built.stderr}`);
		const index = JSON.parse(await fs.readFile(path.join(output, 'index.json'), 'utf8'));
		assert.equal(index.records.length, 16);
		assert.deepEqual([...new Set(index.records.map((record) => record.recordType))].sort(), recordTypes.map((record) => record.recordType).sort());
		for (const record of recordTypes) {
			assert.ok(index.records.some((entry) => entry.title === `CLI ${record.label} "$&"` && entry.kind === record.recordKind));
		}
		const documents = await allJson(output);
		const incident = documents.find((entry) => entry.is === 'issue' && entry.title === incidentTitle);
		assert.ok(incident, 'historical resolved incident reaches generated API');
		assert.equal(incident.resolved, true);
		assert.equal(new Date(incident.createdAt).toISOString(), '2026-05-09T07:00:00.000Z');
		assert.equal(new Date(incident.resolvedAt).toISOString(), '2026-05-09T08:00:00.000Z');
		assert.equal(new Date(incident.resolvedAt) - new Date(incident.createdAt), 3600000);
		for (const title of ['Informational "$&"', 'Draft incident "$&"', 'Maintenance "$&"', 'Postmortem "$&"']) assert.ok(documents.some((entry) => entry.is === 'issue' && entry.title === title), `${title} reaches generated API`);
	} finally {
		await fs.rm(root, { recursive: true, force: true });
	}
});
