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
	if (record.summary) console.log(`Summary: ${record.summary}`);
	if (record.body) console.log(`\n${record.body}`);
}

async function createCmd(title, options) {
	const body = { title, severity: severity(options.severity) || 'notice',
		...(options.affected?.length ? { affected: options.affected } : {}), ...(options.body ? { body: options.body } : {}),
		...(options.summary ? { summary: options.summary } : {}), ...(options.id ? { id: options.id } : {}), ...(options.pin ? { pin: true } : {}) };
	const result = await change(connect(options), 'POST', '/v1/incidents', body);
	if (options.json) return print(result);
	console.log(`Incident ${result.record.id} is published.${published(result)}`);
}

// An update is a new paragraph at the end of the post, as on the web.
async function updateCmd(id, message, options) {
	const client = connect(options), before = await read(client, id);
	const body = { ...(message ? { body: `${before.body || ''}\n\n${message.trim()}`.trimStart() } : {}), ...(options.severity ? { severity: severity(options.severity) } : {}),
		...(options.title ? { title: options.title } : {}), ...(options.affected ? { affected: options.affected } : {}) };
	if (!Object.keys(body).length) throw new CStateError('Write what changed, or give --severity, --title or --affected.');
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
	leaf('create', 'Post a new incident on the status page')
		.argument('<title>', 'Title, up to 300 characters')
		.option('--severity <level>', `${severities.join(', ')} (default notice)`)
		.option('--affected <systems>', 'Affected systems, separated by commas; repeat it for more', list)
		.option('--body <text>', 'What happened and what you do')
		.option('--summary <text>', 'One short line')
		.option('--id <id>', 'Id (default: made by the server)')
		.option('--pin', 'Pin it to the top of the status page')
		.action(createCmd);
	leaf('update', 'Add an update to an incident')
		.argument('<id>', 'Incident id').argument('[message]', 'The update: a new paragraph at the end')
		.option('--severity <level>', `New severity: ${severities.join(', ')}`)
		.option('--title <title>', 'New title')
		.option('--affected <systems>', 'Replace the affected systems, separated by commas', list)
		.action(updateCmd);
	leaf('resolve', 'Resolve an incident').argument('<id>', 'Incident id').argument('[message]', 'A last update').action(resolveCmd);
}
