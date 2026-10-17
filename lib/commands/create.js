import inquirer from 'inquirer';
import moment from 'moment-timezone';
import fs from 'fs-extra';
import path from 'path';
import {
	generateFilename,
	formatDate,
	validateDate,
	validateEndDate,
	writeNewDocument,
	generateFrontmatter,
	generateRecordFrontmatter,
} from '../utils.js';
import { recordTypes, findRecordType } from '../recordTypes.js';
import chalk from 'chalk';
import yaml from 'js-yaml';

async function getComponentChoices({ allowFallback = true, cwd = process.cwd() } = {}) {
	const configPath = path.join(cwd, 'config.yml');
	try {
		const config = yaml.load(await fs.readFile(configPath, 'utf-8'));
		return {
			choices: (config.params?.systems || []).map((system) => system.name),
			readError: false,
		};
	} catch (configError) {
		console.error(
			chalk.red.bold('Error: Could not read or parse config.yml. ') +
			chalk.red('Make sure you are in the root directory of your cState project.\n')
		);

		return {
			choices: allowFallback ? ['API', 'Website', 'Control Panel', 'Other'] : [],
			readError: true,
		};
	}
}

function recordBody(recordType) {
	if (recordType.recordType === 'experiment') {
		return '## What is changing?\n\nDescribe the experiment and the audience included in the test.\n\n## What should people watch?\n\nList the signals that will decide whether this experiment continues.\n';
	}

	if (recordType.recordType === 'roadmap') {
		return '## Direction\n\nDescribe the planned change.\n\n## Current status\n\nDescribe what is known now.\n';
	}

	return `Write the ${recordType.label.toLowerCase()}.\n`;
}

async function createIncident(componentChoices, { prompt, cwd, now }) {
	const questions = [
		{
			type: 'input',
			name: 'title',
			message: "What's the title of the incident?",
			validate: (value) => value.length > 0 || 'Please enter a title',
		},
		{
			type: 'list',
			name: 'type',
			message: 'Is this downtime or informational?',
			choices: ['Downtime', 'Informational'],
		},
		{
			type: 'input',
			name: 'date',
			message: 'When did the issue start (local YYYY-MM-DD HH:mm:ss or ISO with offset)?',
			default: () => moment(now()).format('YYYY-MM-DD HH:mm:ss'),
			when: (answers) => answers.type === 'Downtime',
			validate: (value) => {
				const validity = validateDate(value);
				if (validity !== true) return validity;
				return moment(formatDate(value)).isAfter(moment(now())) ? 'An incident cannot start in the future.' : true;
			},
		},
		{
			type: 'confirm',
			name: 'resolved',
			message: 'Is the issue resolved?',
			when: (answers) => answers.type === 'Downtime',
		},
		{
			type: 'input',
			name: 'resolvedWhen',
			message: 'When was the issue resolved (local YYYY-MM-DD HH:mm:ss or ISO with offset)?',
			when: (answers) => answers.resolved,
			validate: (value, answers) => validateEndDate(value, answers.date, { noFuture: true }),
		},
		{
			type: 'list',
			name: 'severity',
			message: 'What is the severity level?',
			choices: ['notice', 'disrupted', 'down'],
			when: (answers) => answers.type === 'Downtime',
		},
		{
			type: 'checkbox',
			name: 'affected',
			message: 'Which systems are affected?',
			choices: componentChoices,
			when: (answers) => answers.type === 'Downtime',
		},
	];

	const answers = await prompt(questions);
	const date = formatDate(answers.date || now());
	const filename = generateFilename(answers.title, date);
	const frontmatter = generateFrontmatter(answers, date);
	const content = `${frontmatter}\n\n*Monitoring* - ... {{< track "${date}" >}}\n\n*Investigating* - ... {{< track "${date}" >}}\n`;

	return {
		content,
		filePath: path.join(cwd, 'content', 'issues', filename),
		label: 'Incident',
	};
}

async function createRecord(recordType, componentChoices, { prompt, cwd, now }) {
	const questions = [
		{
			type: 'input',
			name: 'title',
			message: `What's the title of the ${recordType.label.toLowerCase()}?`,
			validate: (value) => value.length > 0 || 'Please enter a title',
		},
		{
			type: 'list',
			name: 'state',
			message: 'What is the record state?',
			choices: ['active', 'completed', 'archived'],
			default: recordType.defaultState || 'completed',
			when: () => Boolean(recordType.defaultState),
		},
		{
			type: 'list',
			name: 'severity',
			message: 'Should this experiment appear beside affected components?',
			choices: [
				{ name: 'No, keep it informational', value: 'none' },
				{ name: 'Yes, show it as a notice', value: 'notice' },
			],
			default: recordType.severityDefault || 'none',
			when: () => recordType.recordType === 'experiment',
		},
		{
			type: 'confirm',
			name: 'pin',
			message: 'Pin this experiment on the homepage announcement band?',
			default: recordType.pinDefault || false,
			when: () => recordType.recordType === 'experiment',
		},
		{
			type: 'input',
			name: 'summary',
			message: 'Short experiment summary for status surfaces (optional):',
			when: () => recordType.recordType === 'experiment',
		},
		{
			type: 'checkbox',
			name: 'affected',
			message: 'Which systems does this record relate to?',
			choices: componentChoices,
			when: () => componentChoices.length > 0,
		},
	];

	const answers = await prompt(questions);
	const date = formatDate(answers.date || now());
	const filename = generateFilename(answers.title, date);
	const frontmatter = generateRecordFrontmatter(answers, date, recordType);

	return {
		content: `${frontmatter}\n\n${recordBody(recordType)}`,
		filePath: path.join(cwd, 'content', recordType.section, filename),
		label: recordType.label,
	};
}

async function create({ prompt = inquirer.prompt, cwd = process.cwd(), now = () => new Date() } = {}) {
	const context = { prompt, cwd, now };
	const { choices: componentChoices } = await getComponentChoices({ cwd });
	const contentChoice = await prompt({
		type: 'list',
		name: 'kind',
		message: 'What do you want to create?',
		choices: [
			{ name: 'Incident or informational post', value: 'incident' },
			...recordTypes.map((recordType) => ({
				name: recordType.label,
				value: recordType.recordType,
			})),
		],
	});

	const result = contentChoice.kind === 'incident'
		? await createIncident(componentChoices, context)
		: await createRecord(findRecordType(contentChoice.kind), componentChoices, context);

	await writeNewDocument(result.filePath, result.content);
	console.log(chalk.green(`${result.label} created successfully at: ${result.filePath}`));
	console.log(chalk.yellow('Remember to commit and push your changes!'));
	return result.filePath;
}

export default create;
