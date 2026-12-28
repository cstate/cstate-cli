import { randomBytes } from 'node:crypto';
import { Command } from 'commander';
import slugify from 'slugify';
import { CStateError } from '../agent/client.js';
import { print, connect, part, when, table, readJson, wholeNumber } from './remote-output.js';

// `cstate monitor --monitorbot <action>`: the monitors of a cState Monitor server (/v1/monitors), not of this computer.
// The actions use the same words as the program on this computer where they mean the same thing.

const types = ['http', 'api', 'tcp', 'udp', 'ping', 'dns', 'ssl', 'heartbeat', 'mcp'];
const aliases = { website: 'http', port: 'tcp', cron: 'heartbeat' };
const dnsRecords = ['A', 'AAAA', 'MX', 'TXT', 'CNAME', 'NS', 'SRV', 'PTR', 'SOA', 'CAA'];
const slug = /^[a-z0-9][a-z0-9-]{0,79}$/;

const stateOf = monitor => monitor.paused ? 'paused' : monitor.unknown ? 'unknown' : monitor.last ? (monitor.last.ok ? 'up' : 'down') : 'not checked';
const latency = sample => Number.isFinite(sample?.latencyMs) ? ` (${Math.round(sample.latencyMs)} ms)` : '';
const addressOf = monitor => monitor.url || monitor.host || monitor.dnsConfig?.host || '';

// The fields of the address for a type: a URL for http and api, host:port for tcp and udp, a host for the others.
export function addressFields(type, target, { record } = {}) {
	const web = /^https?:\/\//i.test(target);
	const match = !web && target.match(/^(.+):(\d{1,5})$/);
	const port = match && !match[1].includes(':') && Number(match[2]) >= 1 && Number(match[2]) <= 65535 ? { host: match[1], port: Number(match[2]) } : null;
	if (type === 'http' || type === 'api' || type === 'mcp') return { url: web ? target : `https://${target}` };
	if (type === 'tcp' || type === 'udp') {
		if (!port) throw new CStateError('Use host:port, such as db.example.com:5432.');
		return { host: port.host, [type === 'tcp' ? 'portConfig' : 'udpConfig']: { port: port.port } };
	}
	if (type === 'dns') {
		const recordType = (record || 'A').toUpperCase();
		if (!dnsRecords.includes(recordType)) throw new CStateError(`--record is one of ${dnsRecords.join(', ')}.`);
		return { dnsConfig: { host: target, recordType } };
	}
	if (type === 'ssl') return { host: target.replace(/^https:\/\//i, '').replace(/\/+$/, '') };
	if (type === 'heartbeat') return {};
	return { host: target };
}

export function monitorDefinition(target = '', options = {}) {
	const web = /^https?:\/\//i.test(target), hostPort = !web && /^[^:]+:\d{1,5}$/.test(target);
	const type = options.type ? aliases[options.type] || options.type : web ? 'http' : hostPort ? 'tcp' : target ? 'http' : 'heartbeat';
	if (!types.includes(type)) throw new CStateError(`--type is one of ${types.join(', ')}.`);
	if (!target && type !== 'heartbeat') throw new CStateError('Add an address, such as https://example.com.');
	const every = wholeNumber(options.every, '--every', { max: 604800 });
	const host = target.split('://').pop().split(/[/:]/)[0].replace(/^www\./, '');
	const name = options.name || host || 'Job';
	const id = options.id || slugify(name.replace(/[^\p{L}\p{N}]+/gu, ' '), { lower: true, strict: true }).slice(0, 80).replace(/-+$/, '');
	if (!slug.test(id)) throw new CStateError('Give the monitor an id with --id: lowercase letters, digits and hyphens, up to 80 characters.');
	const monitor = { id, name, type, enabled: !options.paused, ...addressFields(type, target, options) };
	if (type === 'heartbeat') Object.assign(monitor, { period: every ?? 60, secret: randomBytes(32).toString('base64url') });
	else if (every) monitor.interval = every * 1000;
	if (options.contains !== undefined) {
		if (!['http', 'api'].includes(type)) throw new CStateError('--contains works with http and api monitors.');
		monitor.assertions = [{ type: 'body', operator: 'contains', value: options.contains }];
	}
	return monitor;
}

async function listCmd(options) {
	const { monitors } = await connect(options).request('GET', '/v1/monitors');
	if (options.json) return print({ monitors });
	if (!monitors.length) return console.log('No monitors on this server.');
	table(monitors, [['ID', m => m.id], ['TYPE', m => m.type], ['STATE', stateOf], ['LAST CHECK', m => when(m.last?.at)], ['NAME', m => m.name]]);
}

async function showCmd(id, options) {
	const client = connect(options);
	const [{ monitor }, { monitors }] = await Promise.all([client.request('GET', `/v1/monitors/${part(id)}`), client.request('GET', '/v1/monitors')]);
	if (options.json) return print({ monitor });
	const state = monitors.find(m => m.id === monitor.id);
	console.log(`${monitor.name} (${monitor.id})`);
	console.log(`Type: ${monitor.type}${monitor.interval ? `, every ${Math.round(monitor.interval / 1000)} s` : ''}${monitor.type === 'heartbeat' ? `, a signal every ${monitor.period} s` : ''}`);
	if (addressOf(monitor)) console.log(`Address: ${addressOf(monitor)}${monitor.portConfig?.port || monitor.udpConfig?.port ? `:${monitor.portConfig?.port || monitor.udpConfig?.port}` : ''}`);
	if (monitor.workers?.length) console.log(`Workers: ${monitor.workers.join(', ')}`);
	if (state) console.log(`State: ${stateOf(state)}${state.last ? `, checked ${when(state.last.at)}${latency(state.last)}` : ''}`);
	if (state?.last && !state.last.ok && state.last.reason) console.log(`Reason: ${state.last.reason}`);
}

async function addCmd(target, options) {
	const client = connect(options);
	let body;
	if (options.input) {
		if (target || options.name || options.type || options.every || options.contains !== undefined || options.id || options.record) throw new CStateError('Use --input alone, or an address with options.');
		const input = await readJson(options.input);
		body = Array.isArray(input) ? { monitors: input } : input;
	} else body = monitorDefinition(target, options);
	const result = await client.request('POST', '/v1/monitors', body, { timeout: 60000 });
	if (options.json) return print(result);
	if (result.added?.length) console.log(`Added ${result.added.join(', ')}.${options.paused ? ' It stays paused until you resume it.' : ''}`);
	if (result.skipped?.length) console.log(`Skipped ${result.skipped.join(', ')}: a monitor with that id is on the server or in its archive.`);
	if (!result.added?.length) { process.exitCode = 1; return; }
	if (body.type === 'heartbeat') {
		// The signal address holds a secret. Reading it needs the control scope; without it, the Console shows it.
		try { console.log(`Send a signal to: ${(await client.request('GET', `/v1/monitors/${part(body.id)}/heartbeat`)).url}`); }
		catch { console.log('Find the signal address in the Console.'); }
	}
}

async function editCmd(id, target, options) {
	const client = connect(options);
	let changes = {};
	if (options.input) {
		if (target || options.name || options.every || options.contains !== undefined || options.record) throw new CStateError('Use --input alone, or options.');
		changes = await readJson(options.input);
	} else {
		if (options.name) changes.name = options.name;
		if (target || options.every !== undefined || options.contains !== undefined || options.record) {
			const { monitor } = await client.request('GET', `/v1/monitors/${part(id)}`);
			const every = wholeNumber(options.every, '--every', { max: 604800 });
			if (options.record && monitor.type !== 'dns') throw new CStateError('--record works with dns monitors.');
			if (target || options.record) Object.assign(changes, addressFields(monitor.type, target || monitor.dnsConfig?.host || '', { record: options.record || monitor.dnsConfig?.recordType }));
			if (every) Object.assign(changes, monitor.type === 'heartbeat' ? { period: every } : { interval: every * 1000 });
			if (options.contains !== undefined) {
				if (!['http', 'api'].includes(monitor.type)) throw new CStateError('--contains works with http and api monitors.');
				changes.assertions = options.contains ? [{ type: 'body', operator: 'contains', value: options.contains }] : [];
			}
		}
		if (!Object.keys(changes).length) throw new CStateError('Nothing to change. Give a new address, --name, --every, --contains or --input.');
	}
	const { monitor } = await client.request('PATCH', `/v1/monitors/${part(id)}`, changes);
	if (options.json) return print({ monitor });
	console.log(`Monitor ${monitor.id} is saved.`);
}

// As in the apps and on the web: pause and resume use disable and enable, so resume also starts a monitor added paused.
async function switchCmd(id, enabled, options) {
	const result = await connect(options).request('POST', `/v1/monitors/${part(id)}/${enabled ? 'enable' : 'disable'}`, {});
	if (options.json) return print(result);
	console.log(enabled ? `Monitor ${id} runs again.` : `Monitor ${id} is paused.`);
}

async function runCmd(id, options) {
	const client = connect(options);
	const result = await client.request('POST', `/v1/monitors/${part(id)}/run`, {}, { timeout: 330000 });
	if (options.json) return print(result);
	if (result.skipped?.includes(id)) return console.log(`Monitor ${id} did not run: it is paused or runs on workers.`);
	const monitor = (await client.request('GET', '/v1/monitors')).monitors.find(m => m.id === id);
	console.log(`Monitor ${id} is ${monitor ? stateOf(monitor) : 'checked'}${latency(monitor?.last)}.${result.failed?.includes(id) ? ' The status page was not updated yet; the server tries again.' : ''}`);
	if (monitor?.last && !monitor.last.ok && monitor.last.reason) console.log(`Reason: ${monitor.last.reason}`);
}

async function archiveCmd(id, options) {
	const result = await connect(options).request('POST', `/v1/monitors/${part(id)}/archive`, {});
	if (options.json) return print(result);
	console.log(`Monitor ${id} is archived. Its history and incidents stay.`);
}

async function uptimeCmd(id, options) {
	const days = wholeNumber(options.days, '--days', { max: 90 }) ?? 7, to = Date.now();
	const query = new URLSearchParams({ from: new Date(to - days * 86400000).toISOString(), to: new Date(to).toISOString() });
	const result = await connect(options).request('GET', `/v1/monitors/${part(id)}/uptime?${query}`);
	if (options.json) return print(result);
	const window = `last ${days === 1 ? 'day' : `${days} days`}`;
	if (result.availability === null || result.availability === undefined) return console.log(`${id}: no checks in the ${window}.`);
	const down = result.samples?.filter(sample => !sample.ok).length ?? 0;
	console.log(`${id}: ${Number(result.availability.toFixed(3))}% up in the ${window}. ${result.samples?.length ?? 0} checks, ${down} failed.`);
	if (result.last) console.log(`Last check: ${when(result.last.at)}, ${result.last.ok ? 'up' : 'down'}${latency(result.last)}`);
}

export function serverMonitorProgram(remote) {
	const root = new Command('cstate monitor --monitorbot')
		.description('The monitors of your cState Monitor server (CSTATE_URL). Without --monitorbot, cstate monitor uses this computer')
		.helpCommand(false);
	const leaf = (name, description, settings) => remote(root.command(name, settings)).description(description).option('--json', 'Print the server JSON');
	leaf('list', 'List the monitors with their state and last check', { isDefault: true }).alias('ls').allowExcessArguments(false).action(listCmd);
	leaf('show', 'Show one monitor').argument('<id>', 'Monitor id').action(showCmd);
	leaf('add', 'Add a monitor. The address tells the type when you leave out --type')
		.argument('[target]', 'https://example.com, db.example.com:5432 or a host name. Leave it out for --type heartbeat')
		.option('--name <name>', 'Name (default: the host name)')
		.option('--type <type>', types.join(', '))
		.option('--id <id>', 'Id (default: from the name)')
		.option('--every <seconds>', 'Seconds between two checks, or between two signals for heartbeat (default: the server setting; heartbeat 60)')
		.option('--contains <text>', 'Text that must be on the page (http and api)')
		.option('--record <type>', `DNS record type: ${dnsRecords.join(', ')} (default A)`)
		.option('--paused', 'Add it paused')
		.option('--input <file>', 'Add monitors from a JSON file (one monitor, a list, or {"monitors": [...]}), or - for stdin')
		.action(addCmd);
	leaf('edit', 'Change a monitor. Its id and type stay')
		.argument('<id>', 'Monitor id').argument('[target]', 'New address')
		.option('--name <name>', 'New name')
		.option('--every <seconds>', 'Seconds between two checks, or between two signals for heartbeat')
		.option('--contains <text>', 'Text that must be on the page; "" removes the rule (http and api)')
		.option('--record <type>', 'DNS record type')
		.option('--input <file>', 'Changes as a JSON object from a file, or - for stdin')
		.action(editCmd);
	leaf('pause', 'Pause a monitor').argument('<id>', 'Monitor id').action((id, options) => switchCmd(id, false, options));
	leaf('resume', 'Resume a paused monitor').argument('<id>', 'Monitor id').action((id, options) => switchCmd(id, true, options));
	leaf('run', 'Check a monitor now').argument('<id>', 'Monitor id').action(runCmd);
	leaf('archive', 'Archive a monitor. Its history and incidents stay; the Console restores it').alias('rm').argument('<id>', 'Monitor id').action(archiveCmd);
	leaf('uptime', 'Show the uptime and the checks of the last days').alias('history').argument('<id>', 'Monitor id')
		.option('--days <n>', 'Days to look back, 1 to 90 (default 7)').action(uptimeCmd);
	return root;
}

// Takes --monitorbot out of the words, before a -- separator only. Returns null when it is not there.
export function monitorbotWords(words) {
	const end = words.indexOf('--'), head = end < 0 ? words : words.slice(0, end);
	if (!head.includes('--monitorbot')) return null;
	return [...head.filter(word => word !== '--monitorbot'), ...(end < 0 ? [] : words.slice(end))];
}
