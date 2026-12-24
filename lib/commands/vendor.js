import fs from 'node:fs';
import { anyClient } from '../agent/local.js';

// `cstate vendor add github`: your own check next to the status page of the vendor.

const time = at => new Date(at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
export const seen = ({ ok, outage }) => outage ? [outage.seenAt ? `We saw it at ${time(outage.seenAt)}.` : 'Our check works.', outage.postedAt ? `They posted at ${time(outage.postedAt)}.` : 'They have not posted yet.'].join(' ') : ok === false ? 'Our check fails.' : ok === null ? 'No answer from our own check yet.' : 'Our check works.';

export function registerVendor(program) {
	const server = command => command.option('--url <url>', 'The Monitor server').option('--token <token>', 'Its token').option('--json', 'Print JSON');
	const vendor = program.command('vendor').description('Watch the services you depend on: your own check next to their status page');
	const names = value => value.split(',').map(name => name.trim()).filter(Boolean);
	server(vendor.command('list').description('The vendors you watch').option('--ready', 'Show the vendors that have a ready source')).action(async options => {
		const list = await anyClient(options).request('GET', '/v1/vendors'), shown = options.ready ? list.ready : list.watched;
		if (options.json) return console.log(JSON.stringify(shown, null, '\t'));
		if (!shown.length) console.log('You watch no vendor yet. See the ready ones with: cstate vendor list --ready');
		for (const one of shown) console.log(options.ready ? `${one.id.padEnd(14)} ${one.name}` : `${one.id.padEnd(14)} They say: ${one.status}. ${seen(one)}`);
	});
	server(vendor.command('add').description('Watch a vendor').argument('<id>', 'A ready one, such as github, or a new name with --page')
		.option('--name <name>', 'The name of a vendor without a ready source').option('--page <url>', 'Its status page, made with Statuspage').option('--check <url>', 'The address of your own check')
		.option('--component <name>', 'Only this part of the vendor').option('--affected <names>', 'Your components that need it, with commas', names).option('--works <text>', 'What still works when it fails').option('--broken <text>', 'What does not').option('--public', 'Show it on the status page'))
		.action(async (id, { url, token, json, ...values }) => { const { vendor: one } = await anyClient({ url, token }).request('POST', '/v1/vendors', { id, ...values }); console.log(json ? JSON.stringify(one, null, '\t') : `You watch ${one.name}.${one.check ? '' : ' Give an address with --check, so your own check can run too.'}`); });
	server(vendor.command('remove').description('Stop watching a vendor').argument('<id>')).action(async (id, options) => { const answer = await anyClient(options).request('DELETE', `/v1/vendors/${encodeURIComponent(id)}`); console.log(options.json ? JSON.stringify(answer) : 'Removed. Its past outages stay in the export.'); });
	server(vendor.command('draft').description('Write the post about a vendor that fails. It publishes nothing').argument('<id>')).action(async (id, options) => { const { draft } = await anyClient(options).request('GET', `/v1/vendors/${encodeURIComponent(id)}/draft`); console.log(options.json ? JSON.stringify(draft, null, '\t') : `${draft.title}\n\n${draft.body}`); });
	server(vendor.command('export').description('The outages of one month as a table (CSV)').option('--month <month>', 'Such as 2026-12 (default: this month)', new Date().toISOString().slice(0, 7)).option('--output <file>', 'Write to this file')).action(async options => {
		const made = await anyClient(options).request('GET', `/v1/vendors/outages?month=${encodeURIComponent(options.month)}`), text = options.json ? `${JSON.stringify(made.outages, null, '\t')}\n` : made.csv;
		if (options.output) { fs.writeFileSync(options.output, text); console.error(`${made.outages.length} outages written to ${options.output}`); } else process.stdout.write(text);
	});
}
