import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { recordTypes } from '../lib/recordTypes.js';
import { generateRecordFrontmatter, generateFrontmatter } from '../lib/utils.js';

const fixturePath = process.env.CSTATE_V7_FIXTURE
	|| fileURLToPath(new URL('../../../cstate/test/fixtures/v7-index.json', import.meta.url));
const v7Fixture = JSON.parse(fs.readFileSync(fixturePath, 'utf-8'));

const expectedSections = [
	'experiments',
	'release-notes',
	'changelog',
	'roadmap',
	'evals',
	'agent-runs',
	'decisions',
	'research',
];

assert.deepEqual(recordTypes.map((recordType) => recordType.section), expectedSections);
assert.deepEqual(
	recordTypes.map((recordType) => recordType.recordType).sort(),
	[...new Set(v7Fixture.records.map((record) => record.recordType))].sort(),
	'CLI record types should match the canonical v7 fixture'
);

for (const record of v7Fixture.records) {
	assert.equal(record.is, record.recordType);
	assert.equal(typeof record.kind, 'string');
	assert.match(record.state, /^(active|completed|archived)$/);
	assert.match(record.statusImpact, /^(none|notice|disrupted|down)$/);
	assert.equal(typeof record.pin, 'boolean');
	assert.equal(Array.isArray(record.affected), true);
	assert.equal(typeof record.summary, 'string');
	assert.match(record.permalink, /^https?:\/\//);
}

for (const recordType of recordTypes) {
	const templatePath = path.join('lib', 'templates', recordType.template);
	assert.equal(fs.existsSync(templatePath), true, `${templatePath} is missing`);
	const template = fs.readFileSync(templatePath, 'utf-8');
	assert.match(template, /{{frontmatter}}/, `${templatePath} must use generated frontmatter`);

	const frontmatter = generateRecordFrontmatter(
		{
			title: `${recordType.label} title`,
			affected: ['API'],
		},
		'2026-05-09 09:00:00',
		recordType
	);
	assert.match(frontmatter, new RegExp(`recordType: ${recordType.recordType}`));
	assert.match(frontmatter, new RegExp(`recordKind: ${recordType.recordKind}`));
	assert.doesNotMatch(frontmatter, /^kind:/m);
	assert.doesNotMatch(frontmatter, /section: issue/);
	assert.doesNotMatch(frontmatter, /resolved:/);
	assert.match(frontmatter, /affected:\n  - "API"/);
}

const experimentType = recordTypes.find((recordType) => recordType.recordType === 'experiment');
const experimentFrontmatter = generateRecordFrontmatter(
	{
		title: 'Search rollout',
		state: 'active',
		severity: 'notice',
		pin: true,
		summary: 'Testing search ranking with a small group.',
		affected: ['Search'],
	},
	'2026-05-09 09:00:00',
	experimentType
);
assert.match(experimentFrontmatter, /recordType: experiment/);
assert.match(experimentFrontmatter, /recordKind: experiment/);
assert.match(experimentFrontmatter, /state: active/);
assert.match(experimentFrontmatter, /severity: notice/);
assert.match(experimentFrontmatter, /pin: true/);
assert.match(experimentFrontmatter, /summary: "Testing search ranking with a small group."/);
assert.doesNotMatch(experimentFrontmatter, /^kind:/m);

const fixtureExperiment = v7Fixture.records.find((record) => record.recordType === 'experiment');
assert.ok(fixtureExperiment, 'shared v7 fixture should include an experiment record');
assert.equal(findRecordByType(fixtureExperiment.recordType)?.section, 'experiments');
assert.equal(fixtureExperiment.kind, 'experiment');
assert.equal(fixtureExperiment.statusImpact, 'notice');
assert.equal(fixtureExperiment.pin, true);

const incidentFrontmatter = generateFrontmatter(
	{
		title: 'API DNS resolution error',
		type: 'Downtime',
		severity: 'down',
		affected: ['API'],
	},
	'2026-05-09 09:00:00'
);
assert.match(incidentFrontmatter, /section: issue/);
assert.match(incidentFrontmatter, /resolved: false/);
assert.match(incidentFrontmatter, /severity: down/);

console.log('cstate-cli v7 template verification passed.');

function findRecordByType(recordType) {
	return recordTypes.find((entry) => entry.recordType === recordType);
}
