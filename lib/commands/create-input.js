import fs from 'node:fs/promises';
import path from 'node:path';
import yaml from 'js-yaml';
import { findRecordType, recordTypes } from '../recordTypes.js';
import { formatDate, generateFilename, generateFrontmatter, generateRecordFrontmatter, writeNewDocument } from '../utils.js';

const fields = new Set(['recordType', 'title', 'date', 'body', 'affected', 'state', 'severity', 'pin', 'summary', 'resolved', 'resolvedWhen', 'informational', 'automated']);

// The headless entry point uses the same filenames, serializers and exclusive
// file creation as interactive authoring. It never commits, pushes or serves.
export async function createFromInput(document, { cwd = process.cwd(), now = () => new Date(),dryRun=false } = {}) {
	if (!document || typeof document !== 'object' || Array.isArray(document)) throw new Error('Input must be a JSON object.');
	for (const key of Object.keys(document)) if (!fields.has(key)) throw new Error(`Unknown input field: ${key}`);
	if (typeof document.title !== 'string' || !document.title.trim()) throw new Error('A nonempty title is required.');
	for (const key of ['body', 'summary', 'date', 'resolvedWhen']) {
		if (document[key] !== undefined && typeof document[key] !== 'string') throw new Error(`${key} must be a string.`);
	}
	for (const key of ['pin', 'resolved', 'informational', 'automated']) {
		if (document[key] !== undefined && typeof document[key] !== 'boolean') throw new Error(`${key} must be a boolean.`);
	}
	const affected = document.affected ?? [];
	if (!Array.isArray(affected) || affected.some(value => typeof value !== 'string' || !value.trim())) throw new Error('affected must be an array of component names.');
	const config = yaml.load(await fs.readFile(path.join(cwd, 'config.yml'), 'utf8'));
	const components = new Set((config?.params?.systems ?? []).map(system => system.name));
	for (const component of affected) if (!components.has(component)) throw new Error(`Unknown affected component: ${component}`);
	const kind = document.recordType ?? 'incident';
	const record = findRecordType(kind);
	if (kind !== 'incident' && !record) throw new Error(`recordType must be incident or one of: ${recordTypes.map(item => item.recordType).join(', ')}`);
	const date = formatDate(document.date ?? now());
	let frontmatter;
	if (kind === 'incident') {
		if (new Date(date) > now()) throw new Error('An incident cannot start in the future.');
		if (document.state !== undefined) throw new Error('Incidents use resolved, not state.');
		if (document.severity !== undefined && !['notice', 'disrupted', 'down'].includes(document.severity)) throw new Error('Incident severity must be notice, disrupted or down.');
		if (document.resolvedWhen !== undefined && document.resolved !== true) throw new Error('resolvedWhen requires resolved: true.');
		if (document.informational && (document.resolvedWhen !== undefined || document.resolved === true)) throw new Error('Informational posts do not use resolution times.');
		frontmatter = generateFrontmatter({ ...document, affected, type: document.informational ? 'Informational' : 'Downtime', severity: document.severity ?? 'notice' }, date);
		const extra = [];
		if (document.pin !== undefined) extra.push(`pin: ${document.pin}`);
		if (document.summary !== undefined) extra.push(`summary: ${JSON.stringify(document.summary)}`);
		if (extra.length) frontmatter = frontmatter.replace(/\n---$/, `\n${extra.join('\n')}\n---`);
	} else {
		for (const key of ['resolved', 'resolvedWhen', 'informational']) if (document[key] !== undefined) throw new Error(`${key} is only supported for incident records.`);
		if (document.state !== undefined && !['active', 'completed', 'archived'].includes(document.state)) throw new Error('state must be active, completed or archived.');
		if (document.severity !== undefined && !['none', 'notice'].includes(document.severity)) throw new Error('Non-incident severity must be none or notice.');
		frontmatter = generateRecordFrontmatter({ ...document, affected }, date, record);
	}
	if (document.automated !== undefined) frontmatter = frontmatter.replace(/\n---$/, `\nautomated: ${document.automated}\n---`);
	const filePath = path.join(cwd, 'content', record?.section ?? 'issues', generateFilename(document.title, date));
	if(!dryRun)await writeNewDocument(filePath, `${frontmatter}\n\n${document.body ?? ''}\n`);
	return { path: filePath, recordType: record?.recordType ?? 'incident',...(dryRun?{valid:true,markdown:`${frontmatter}\n\n${document.body ?? ''}\n`}:{}) };
}

export default async function createInputCommand(options) {
	const cwd = path.resolve(options.site ?? process.cwd());
	let text;
	if (options.input === '-') {
		const chunks = [];
		for await (const chunk of process.stdin) chunks.push(chunk);
		text = Buffer.concat(chunks).toString('utf8');
	} else {
		text = await fs.readFile(path.resolve(options.input), 'utf8');
	}
	const result = await createFromInput(JSON.parse(text), { cwd,dryRun:options.validate===true });
	console.log((options.json || options.validate) ? JSON.stringify(result) : `Created ${result.recordType}: ${result.path}`);
	return result;
}
