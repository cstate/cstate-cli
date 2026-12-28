import os from 'node:os';
import { createClient, resolveConfig, outcomes, seconds, CStateError } from '../agent/client.js';
import { createConnection } from '../mcp/connection.js';

const print = value => console.log(JSON.stringify(value, null, 2));
// An agent on this computer needs no address and no token. `asks` and `answer` are for a person and still want both: an agent must not answer itself.
const connect = async options => (await createConnection(options, process.env, () => options.agent)()).client;
const who = ask => [ask.agent, ask.device].filter(Boolean).join(' on ');

// cstate ask: exit 0 approved, 2 denied, 3 expired or no answer in time, 1 for every other failure.
export async function askCmd(title, options) {
	if (!['approval', 'question'].includes(options.kind)) throw new CStateError('--kind is approval or question.');
	const wait = options.wait === undefined ? undefined : seconds(options.wait, '--wait', { fallback: 600 });
	const expiresIn = seconds(options.expires, '--expires', { fallback: wait });
	const client = await connect(options);
	let ask = await client.createAsk({ title, kind: options.kind, agent: options.agent, device: os.hostname(),
		...(options.detail ? { detail: options.detail } : {}), ...(expiresIn ? { expiresIn } : {}) });
	if (wait === undefined) {
		if (options.json) print({ ask }); else console.log(`Ask ${ask.id} is pending. Check it with: cstate asks`);
		return;
	}
	if (!options.json) console.error(`Waiting up to ${wait} s for an answer to ask ${ask.id}...`);
	ask = await client.waitForAsk(ask, wait);
	const outcome = outcomes[ask.state];
	if (options.json) print({ decision: outcome.decision, note: ask.note, ask });
	else {
		console.log(ask.state === 'pending' ? 'No answer in time.' : `${ask.state[0].toUpperCase()}${ask.state.slice(1)}${ask.answeredBy ? ` by ${ask.answeredBy}` : ''}.`);
		if (ask.note) console.log(`Note: ${ask.note}`);
	}
	process.exitCode = outcome.exitCode;
}

export async function asksCmd(options) {
	const asks = await createClient(resolveConfig(options)).listAsks(options.all ? 'all' : 'pending');
	if (options.json) return print({ asks });
	if (!asks.length) return console.log(options.all ? 'No asks.' : 'No pending asks.');
	for (const ask of asks) console.log([ask.id, ask.state, ask.kind, ask.title, who(ask) && `(${who(ask)})`, ask.note && `note: ${ask.note}`].filter(Boolean).join('  '));
}

export async function answerCmd(id, decision, options) {
	if (!['approve', 'deny'].includes(decision)) throw new CStateError('Answer with approve or deny.');
	if (options.note !== undefined && (!options.note.trim() || options.note.length > 1000)) throw new CStateError('--note is 1 to 1000 characters.');
	const ask = await createClient(resolveConfig(options)).answer(id, decision, options.note);
	if (options.json) return print({ ask });
	console.log(`Ask ${ask.id} is ${ask.state}.${ask.note ? ` Note: ${ask.note}` : ''}`);
}

// cstate ask answer <id> --approve|--deny --note "...": the same answer, with the decision as a flag.
export function askAnswerCmd(id, options) {
	if (!!options.approve === !!options.deny) throw new CStateError('Use --approve or --deny.');
	return answerCmd(id, options.approve ? 'approve' : 'deny', options);
}

export async function pageCmd(title, options) {
	const page = await (await connect(options)).page({ title, agent: options.agent, ...(options.detail ? { detail: options.detail } : {}) });
	if (options.json) return print({ page });
	console.log(`Page ${page.id} is ${page.status}. Recipients: ${page.recipients?.length ? page.recipients.join(', ') : 'nobody is on call right now'}.`);
}

export async function statusCmd(options) {
	const status = await (await connect({ agent: process.env.CSTATE_AGENT || 'cstate-cli', ...options })).status();
	if (options.json) return print(status);
	const run = status.lastRun;
	console.log(`cState MonitorBot API ${status.apiVersion}`);
	console.log(`Signed in as: ${status.principal?.name || status.principal?.id}${status.principal?.role ? ` (${status.principal.role})` : ''}`);
	console.log(`Mode: ${status.dryRun ? 'dry run (nothing is published)' : 'live'}`);
	console.log(`Checks: ${status.running ? 'running now' : 'idle'}`);
	console.log(run ? `Last run: ${run.finishedAt || run.startedAt}, ${run.checked.length} checked, ${run.failed.length} failed, ${run.skipped.length} skipped` : 'Last run: none yet');
	if (run?.failed.length) console.log(`Failed: ${run.failed.join(', ')}`);
}
