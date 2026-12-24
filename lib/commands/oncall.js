import { CStateError } from '../agent/client.js';
import { print, connect, part, when, timeOption } from './remote-output.js';

// On call through a cState Monitor server: who is on call, pages and covers (/v1/oncall).
// GET /v1/oncall answers with members, schedules, pages and covers keyed by id, and `current`:
// per schedule the member on call now and the shifts of the next seven days, the current one first.

const nameOf = (data, memberId) => memberId ? data.members?.[memberId]?.name || memberId : 'nobody';
const pageOrder = (a, b) => Number(new Date(b.createdAt)) - Number(new Date(a.createdAt));

export async function oncallShowCmd(options) {
	const data = await connect(options).request('GET', '/v1/oncall');
	if (options.json) return print(data);
	const name = memberId => nameOf(data, memberId);
	if (!data.current?.length) console.log('No on-call schedules yet. Add one on the web or in the Console.');
	for (const entry of data.current || []) {
		const [now, ...next] = entry.shifts || [];
		const schedule = data.schedules?.[entry.scheduleId]?.name || entry.scheduleId;
		console.log(entry.member ? `${schedule}: ${name(entry.member)} is on call${now?.end ? ` until ${when(now.end)}` : ''}.` : `${schedule}: nobody is on call now.`);
		for (const shift of next.slice(0, 3)) console.log(`  Next: ${name(shift.memberId)}, ${when(shift.start)} to ${when(shift.end)}`);
	}
	const pages = Object.values(data.pages || {}).filter(page => page.status !== 'resolved').sort(pageOrder);
	if (pages.length) {
		console.log('\nOpen pages:');
		for (const page of pages) console.log(`  ${page.id}  ${page.status}  ${page.title}  (since ${when(page.createdAt)}${page.recipients?.length ? `, to ${page.recipients.map(name).join(', ')}` : ''})`);
	}
	const covers = Object.values(data.covers || {}).filter(cover => cover.state === 'requested');
	if (covers.length) {
		console.log('\nCover requests:');
		for (const cover of covers) console.log(`  ${cover.id}  ${name(cover.requestedBy)} asks ${name(cover.memberId)} to cover ${data.schedules?.[cover.scheduleId]?.name || cover.scheduleId}, ${when(cover.start)} to ${when(cover.end)}`);
	}
}

// A token of a person knows its member. An owner token without a member names one with --member.
export async function pageAckCmd(id, options) {
	let page;
	try { page = await connect(options).request('POST', `/v1/oncall/pages/${part(id)}/acknowledge`, options.member ? { memberId: options.member } : {}); }
	catch (error) {
		if (error.status === 400 && /acknowledging member/.test(error.message)) throw new CStateError('This token has no on-call member. Add --member <member id>.', { status: 400 });
		throw error;
	}
	if (options.json) return print({ page });
	console.log(`Page ${page.id} is ${page.status}.`);
}

export async function pageResolveCmd(id, options) {
	const page = await connect(options).request('POST', `/v1/oncall/pages/${part(id)}/resolve`, {});
	if (options.json) return print({ page });
	console.log(`Page ${page.id} is ${page.status}.`);
}

export async function coverRequestCmd(options) {
	const client = connect(options);
	const start = timeOption(options.start, '--start'), end = timeOption(options.end, '--end');
	if (Date.parse(end) <= Date.parse(start)) throw new CStateError('--end must be after --start.');
	let scheduleId = options.schedule;
	if (!scheduleId) {
		const schedules = Object.keys((await client.request('GET', '/v1/oncall')).schedules || {});
		if (schedules.length !== 1) throw new CStateError(schedules.length ? `Choose a schedule with --schedule: ${schedules.join(', ')}.` : 'This server has no on-call schedule.');
		[scheduleId] = schedules;
	}
	let requestedBy = options.by;
	if (!requestedBy) {
		requestedBy = (await client.status()).principal?.memberId;
		if (!requestedBy) throw new CStateError('This token has no on-call member. Add --by <member id>.');
	}
	const cover = await client.request('POST', '/v1/oncall/covers', { scheduleId, requestedBy, memberId: options.member, start, end });
	if (options.json) return print({ cover });
	console.log(`Cover ${cover.id} is ${cover.state}. ${options.member} gets a message.`);
}

// Decline and withdraw are newer. An older server does not have them, and says so in /v1/status.
async function coverChange(id, action, options) {
	const client = connect(options);
	if (action !== 'accept' && !(await client.status()).capabilities?.coverDecline) {
		throw new CStateError('This cState Monitor server cannot decline or withdraw a cover. Update the server, then try again.');
	}
	const result = await client.request('POST', `/v1/oncall/covers/${part(id)}/${action}`, {});
	const cover = result?.cover || result;
	if (options.json) return print({ cover });
	console.log(`Cover ${cover.id} is ${cover.state}.`);
}
export const coverAcceptCmd = (id, options) => coverChange(id, 'accept', options);
export const coverDeclineCmd = (id, options) => coverChange(id, 'decline', options);
export const coverWithdrawCmd = (id, options) => coverChange(id, 'withdraw', options);

export function registerOncall(program, remote) {
	const json = command => command.option('--json', 'Print the server JSON');
	const leaf = (parent, name, description, settings) => json(remote(parent.command(name, settings))).description(description);
	const oncall = program.command('oncall')
		.description('On call on your cState Monitor server: who is on call, pages and covers');
	leaf(oncall, 'show', 'Who is on call now, the next shifts, open pages and cover requests', { isDefault: true })
		.allowExcessArguments(false).action(oncallShowCmd);
	leaf(oncall, 'ack', 'Acknowledge a page: the repeats and escalation stop').alias('acknowledge')
		.argument('<page>', 'Page id').option('--member <id>', 'Acknowledge as this member (default: the member of the token)').action(pageAckCmd);
	leaf(oncall, 'resolve', 'Resolve a page').argument('<page>', 'Page id').action(pageResolveCmd);

	const cover = oncall.command('cover').description('Ask someone to take your shift, and answer such a request');
	leaf(cover, 'request', 'Ask a member to cover a time of your shift')
		.requiredOption('--member <id>', 'Who covers')
		.requiredOption('--start <time>', 'Start, for example 2026-12-25T09:00 (your time zone)')
		.requiredOption('--end <time>', 'End')
		.option('--schedule <id>', 'Schedule (default: the only schedule)')
		.option('--by <id>', 'Who asks (default: the member of the token)')
		.action(coverRequestCmd);
	leaf(cover, 'accept', 'Accept a cover request: the shift is yours').argument('<cover>', 'Cover id').action(coverAcceptCmd);
	leaf(cover, 'decline', 'Decline a cover request').argument('<cover>', 'Cover id').action(coverDeclineCmd);
	leaf(cover, 'withdraw', 'Take back your own cover request').argument('<cover>', 'Cover id').action(coverWithdrawCmd);
}
