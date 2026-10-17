import moment from 'moment-timezone';
import slugify from 'slugify';
import fs from 'fs-extra';
import path from 'node:path';

// Inputs without an offset use the operator's local timezone. Serialized dates
// always carry UTC so Hugo, browsers, and other operators agree on the instant.
function parseDate(value) {
	if (value === undefined || value === null) throw new Error('A date is required.');
	let parsed;
	if (typeof value === 'string') {
		if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(value)) {
			parsed = moment(value, 'YYYY-MM-DD HH:mm:ss', true);
			// Reject local times skipped by a daylight-saving transition.
			if (parsed.format('YYYY-MM-DD HH:mm:ss') !== value) parsed = moment.invalid();
		} else if (/T.*(?:Z|[+-]\d{2}:?\d{2})$/i.test(value)) {
			parsed = moment.parseZone(value, moment.ISO_8601, true);
		} else {
			parsed = moment.invalid();
		}
	} else {
		parsed = moment(value);
	}
	if (!parsed.isValid()) throw new Error('Enter a valid local date (YYYY-MM-DD HH:mm:ss) or ISO timestamp with an explicit offset.');
	return parsed;
}

function formatDate(date) {
	return parseDate(date).toISOString();
}

function validateDate(value) {
	try { parseDate(value); return true; } catch (error) { return error.message; }
}

function validateEndDate(value, start, { noFuture = false } = {}) {
	try {
		const end = parseDate(value);
		if (end.isBefore(parseDate(start))) return 'The end time must be at or after the start time.';
		if (noFuture && end.isAfter(moment())) return 'A resolved issue cannot have a future resolution time.';
		return true;
	} catch (error) { return error.message; }
}

function generateFilename(title, date) {
	const formattedDate = parseDate(date).utc().format('YYYY_MM_DD');
	const slugifiedTitle = slugify(title, { lower: true, strict: true }) || 'untitled';
	return `${formattedDate}_${slugifiedTitle}.md`;
}

async function writeNewDocument(filePath, content) {
	await fs.ensureDir(path.dirname(filePath));
	try {
		await fs.writeFile(filePath, content, { flag: 'wx' });
	} catch (error) {
		if (error.code === 'EEXIST') throw new Error(`A document already exists at ${filePath}. Choose a different title or edit the existing document. No content was overwritten.`);
		throw error;
	}
}

function fillTemplate(content, values) {
	return content.replace(/{{(\w+)}}/g, (placeholder, key) =>
		Object.hasOwn(values, key) ? String(values[key] ?? '') : placeholder);
}

function formatYamlString(value) {
	return JSON.stringify(value || '');
}

function formatYamlList(values) {
	if (!values || values.length === 0) {
		return '';
	}

	return `\naffected:\n${values.map((value) => `  - ${formatYamlString(value)}`).join('\n')}`;
}

function normalizeRecordSeverity(value) {
	return ['none', 'notice'].includes(value) ? value : 'none';
}

function generateFrontmatter(answers, date) {
	const isInformational = answers.type === 'Informational';
	// Default resolved to false for new incidents
	const isResolved = answers.resolved === undefined ? false : answers.resolved;

	let frontmatter = `---
title: ${formatYamlString(answers.title)}
date: ${formatDate(date)}
resolved: ${isResolved}`;

	if (isResolved && !isInformational) {
		if (!answers.resolvedWhen) throw new Error('A resolved incident requires a resolution time.');
		const validity = validateEndDate(answers.resolvedWhen, date, { noFuture: true });
		if (validity !== true) throw new Error(validity);
		frontmatter += `\nresolvedWhen: ${formatDate(answers.resolvedWhen)}`;
	}

	if (isInformational) {
		frontmatter += `\ninformational: true`;
	}
	if (answers.template === 'Experiment') {
		frontmatter += `\nexperiment: true`;
	}
	if (!isInformational && answers.severity) {
		frontmatter += `\nseverity: ${answers.severity}`;
	}
	frontmatter += formatYamlList(answers.affected);
	frontmatter += `\nsection: issue\n---`;

	return frontmatter;
}

function generatePostmortemFrontmatter(answers, date) {
	let frontmatter = `---
title: ${formatYamlString(answers.title)}
date: ${formatDate(date)}
informational: true`;

	frontmatter += formatYamlList(answers.affected);
	frontmatter += `\nsection: issue\n---`;

	return frontmatter;
}

function generateRecordFrontmatter(answers, date, recordType) {
	let frontmatter = `---
title: ${formatYamlString(answers.title)}
date: ${formatDate(date)}
recordType: ${recordType.recordType}
recordKind: ${recordType.recordKind || recordType.recordType}`;

	const state = answers.state || recordType.defaultState;
	if (state) {
		frontmatter += `\nstate: ${state}`;
	}

	if (recordType.recordType === 'experiment' || answers.severity) {
		frontmatter += `\nseverity: ${normalizeRecordSeverity(answers.severity || recordType.severityDefault)}`;
	}

	if (recordType.recordType === 'experiment' || answers.pin !== undefined) {
		frontmatter += `\npin: ${Boolean(answers.pin ?? recordType.pinDefault)}`;
	}

	frontmatter += formatYamlList(answers.affected);

	if (answers.summary) {
		frontmatter += `\nsummary: ${formatYamlString(answers.summary)}`;
	}

	frontmatter += '\n---';

	return frontmatter;
}

export {
	formatDate,
	parseDate,
	validateDate,
	validateEndDate,
	writeNewDocument,
	fillTemplate,
	generateFilename,
	generateFrontmatter,
	generatePostmortemFrontmatter,
	generateRecordFrontmatter,
};
