import { randomUUID } from 'node:crypto';
import { CStateError } from '../agent/client.js';
import { print, connect, part, when, table, list } from './remote-output.js';

// Incidents through a cState Monitor server (/v1/incidents). The server writes the post on the status page.
// `cstate create` still writes a Hugo file in this folder; this command does not touch local files.

const severities = ['notice', 'disrupted', 'down'];
const write = { timeout: 60000 };
const severity = value => {
	if (value !== undefined && !severities.includes(value)) throw new CStateError(`--severity is one of ${severities.join(', ')}.`);
	return value;
};
// In dry run the server keeps nothing: the record is not saved and the status page does not change.
const published = result => result.dryRun ? ' The server is in dry run: nothing was saved, and the status page did not change.' : '';

// Every write has its own Idempotency-Key. A change names the revision it read, so two people cannot overwrite each other.
async function change(client, method, route, body, revision) {
	try {
		return await client.request(method, route, body, { ...write, headers: { 'Idempotency-Key': randomUUID(), ...(revision ? { 'If-Match': `"${revision}"` } : {}) } });
	} catch (error) {
		if (error.status === 412) throw new CStateError('Someone changed the incident at the same time. Run the command again.', { status: 412 });
		throw error;
	}
}
// What a post says in fixed places. An empty text takes it away. A time is an ISO time, or a time from now such as 30m or 2h.
const time = (value, past) => {
	if (!value) return null;
	const wait = /^(\d{1,4})\s*(m|min|h|d)$/.exec(value.trim()), at = wait ? Date.now() + (past ? -1 : 1) * wait[1] * { m: 6e4, min: 6e4, h: 36e5, d: 864e5 }[wait[2]] : Date.parse(value);
	if (!Number.isFinite(at)) throw new CStateError(`"${value}" is not a time. Write 30m, 2h or 2027-03-14T10:00:00Z.`);
	return new Date(at).toISOString();
};
const impact = (value, all = {}) => {
	const [, name, level] = /^(.+?)=(\w+)$/.exec(value) || [];
	if (!severities.includes(level)) throw new CStateError(`--impact is a component and its severity, such as "API=down". A severity is one of ${severities.join(', ')}.`);
	return { ...all, [name.trim()]: level };
};
const facts = options => ({
	...(options.works !== undefined ? { works: options.works } : {}), ...(options.broken !== undefined ? { broken: options.broken } : {}), ...(options.workaround !== undefined ? { workaround: options.workaround } : {}),
	...(options.nextUpdate !== undefined ? { nextUpdate: time(options.nextUpdate) } : {}), ...(options.started !== undefined ? { impactStart: time(options.started, true) } : {}), ...(options.impact ? { impacts: options.impact } : {}),
});
const withFacts = command => command.option('--broken <text>', 'What does not work').option('--works <text>', 'What still works').option('--workaround <text>', 'What people can do now')
	.option('--next-update <time>', 'When the next news comes: 30m, 2h or a date').option('--started <time>', 'When the problem began: 20m (ago) or a date').option('--impact <component=severity>', 'The severity of one component; repeat it for more', impact);
const read = async (client, id) => (await client.request('GET', `/v1/incidents/${part(id)}`)).record;

async function listCmd(options) {
	const records = (await connect(options).request('GET', '/v1/incidents')).records
		.filter(record => options.all || record.state === 'active')
		.sort((a, b) => Date.parse(b.date) - Date.parse(a.date));
	if (options.json) return print({ records });
	if (!records.length) return console.log(options.all ? 'No incidents on this server.' : 'No open incidents. Add --all for resolved ones.');
	table(records, [['ID', r => r.id], ['STATE', r => r.state === 'active' ? 'open' : r.state === 'completed' ? 'resolved' : r.state], ['SEVERITY', r => r.severity], ['DATE', r => when(r.date)], ['TITLE', r => r.title]]);
}

async function showCmd(id, options) {
	const record = await read(connect(options), id);
	if (options.json) return print({ record });
	console.log(`${record.title} (${record.id})`);
	console.log(`${record.state === 'active' ? 'Open' : record.state === 'completed' ? 'Resolved' : 'Archived'}, ${record.severity}, since ${when(record.date)}${record.resolvedAt ? `, resolved ${when(record.resolvedAt)}` : ''}`);
	if (record.affected?.length) console.log(`Affected: ${record.affected.join(', ')}`);
	for (const [key, name] of [['broken', 'Does not work'], ['works', 'Works'], ['workaround', 'What people can do now']]) if (record[key]) console.log(`${name}: ${record[key]}`);
	if (record.nextUpdate) console.log(`Next update by ${when(record.nextUpdate)}`);
	if (record.unconfirmed) console.log('Seen by checks. Nobody has confirmed it.');
	if (record.summary) console.log(`Summary: ${record.summary}`);
	if (record.body) console.log(`\n${record.body}`);
}

async function createCmd(title, options) {
	const body = { title, severity: severity(options.severity) || 'notice',
		...(options.affected?.length ? { affected: options.affected } : {}), ...(options.body ? { body: options.body } : {}),
		...(options.summary ? { summary: options.summary } : {}), ...(options.id ? { id: options.id } : {}), ...(options.pin ? { pin: true } : {}), ...facts(options) };
	// A component with a severity of its own is an affected one.
	if (options.impact) body.affected = [...new Set([...(body.affected || []), ...Object.keys(options.impact)])];
	const result = await change(connect(options), 'POST', '/v1/incidents', body);
	if (options.json) return print(result);
	console.log(`Incident ${result.record.id} is published.${published(result)}`);
}

// An update is a new paragraph at the end of the post, as on the web.
async function updateCmd(id, message, options) {
	const client = connect(options), before = await read(client, id);
	const body = { ...(message ? { body: `${before.body || ''}\n\n${message.trim()}`.trimStart() } : {}), ...(options.severity ? { severity: severity(options.severity) } : {}),
		...(options.title ? { title: options.title } : {}), ...(options.affected ? { affected: options.affected } : {}), ...facts(options) };
	if (options.impact) body.impacts = { ...before.impacts, ...options.impact };
	if (options.impact) body.affected = [...new Set([...(body.affected || before.affected || []), ...Object.keys(options.impact)])];
	if (!Object.keys(body).length) throw new CStateError('Write what changed, or give an option, such as --severity or --next-update.');
	const result = await change(client, 'PATCH', `/v1/incidents/${part(id)}`, body, before.revision);
	if (options.json) return print(result);
	console.log(`Incident ${result.record.id} is updated.${published(result)}`);
}

async function resolveCmd(id, message, options) {
	const client = connect(options), before = await read(client, id);
	const body = message ? { body: `${before.body || ''}\n\n${message.trim()}`.trimStart() } : {};
	const result = await change(client, 'POST', `/v1/incidents/${part(id)}/resolve`, body, before.revision);
	if (options.json) return print(result);
	console.log(`Incident ${result.record.id} is resolved.${published(result)}`);
}

export function registerIncident(program, remote) {
	const incident = program.command('incident')
		.description('Incidents on your cState Monitor server: list, show, create, update and resolve. cstate create writes local files instead');
	const leaf = (name, description, settings) => remote(incident.command(name, settings)).description(description).option('--json', 'Print the server JSON');
	leaf('list', 'List open incidents', { isDefault: true }).allowExcessArguments(false).option('--all', 'Also resolved and archived incidents').action(listCmd);
	leaf('show', 'Show one incident with its text').argument('<id>', 'Incident id').action(showCmd);
	withFacts(leaf('create', 'Post a new incident on the status page')
		.argument('<title>', 'Title, up to 300 characters')
		.option('--severity <level>', `${severities.join(', ')} (default notice)`)
		.option('--affected <systems>', 'Affected systems, separated by commas; repeat it for more', list)
		.option('--body <text>', 'What happened and what you do')
		.option('--summary <text>', 'One short line')
		.option('--id <id>', 'Id (default: made by the server)')
		.option('--pin', 'Pin it to the top of the status page'))
		.action(createCmd);
	withFacts(leaf('update', 'Add an update to an incident')
		.argument('<id>', 'Incident id').argument('[message]', 'The update: a new paragraph at the end')
		.option('--severity <level>', `New severity: ${severities.join(', ')}`)
		.option('--title <title>', 'New title')
		.option('--affected <systems>', 'Replace the affected systems, separated by commas', list))
		.action(updateCmd);
	leaf('resolve', 'Resolve an incident').argument('<id>', 'Incident id').argument('[message]', 'A last update').action(resolveCmd);
}
