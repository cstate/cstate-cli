import path from 'node:path';
import fs from 'node:fs';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { CStateError } from '../agent/client.js';
import { detect } from '../runner/agents.js';
import { load } from '../runner/config.js';
import { ready } from '../night/ready.js';
import { back, keep, top } from '../night/checkpoint.js';
import { answers, folderOf, leave, list, live, newId, read, settle, write } from '../night/store.js';

// `cstate night`: an agent works while you sleep. In the morning it is done, or it stopped for a reason that fits in one line.

const entry = fileURLToPath(new URL('../../bin/cstate.js', import.meta.url));
const words = { working: 'works', waiting: 'waits for you', limit: 'waits for the reset', done: 'done', stopped: 'stopped', looping: 'looping' };
const settings = () => { try { return load(); } catch { return { agents: null }; } };
const one = id => { const run = settle(read(id === 'last' ? list()[0]?.id || 'none' : id)); if (!run) throw new CStateError('This run does not exist. See: cstate night list'); return run; };

function choose(options) {
	const folder = path.resolve(options.folder || '.'); if (!fs.statSync(folder, { throwIfNoEntry: false })?.isDirectory()) throw new CStateError('This folder does not exist.');
	const all = detect(settings(), process.env, { versions: false }), agent = options.agent ? all.find(item => item.id === options.agent) : all[0];
	if (options.agent && !agent) throw new CStateError(`${options.agent} is not on this computer. Found: ${all.map(item => item.id).join(', ') || 'none'}.`);
	const cap = Number(options.cap ?? 5), hours = Number(options.hours ?? 10);
	if (!(cap >= 0 && cap <= 1000)) throw new CStateError('--cap is in dollars, up to 1000.'); if (!(hours > 0 && hours <= 72)) throw new CStateError('--hours is up to 72.');
	return { folder: top(folder) || folder, agent: agent && options.model ? { ...agent, model: options.model } : agent, cap, minutes: hours * 60, check: options.check, logins: options.login };
}
function show(state) { for (const row of state.rows) console.log(`${{ ok: '✓', warn: '!', stop: '✗' }[row.state]} ${row.title.padEnd(22)}${row.note}`); console.log(state.ready ? 'Ready for the night.' : 'Not ready yet.'); }
export function line(run) { const open = run.questions.filter(question => question.answer === null).length; return `${run.id}  ${words[run.state].padEnd(20)} $${run.spent.toFixed(2)}  ${run.files} file${run.files === 1 ? '' : 's'}  ${run.title}${open ? `  (${open} question${open === 1 ? '' : 's'})` : ''}`; }
function detail(run) {
	console.log(`${run.title}\n${words[run.state][0].toUpperCase()}${words[run.state].slice(1)}${run.reason ? `: ${run.reason}` : ''}`);
	console.log(`$${run.spent.toFixed(2)} of $${run.cap}, ${run.rounds.length} rounds, ${run.files} files changed, ${run.agent}${run.model ? ` (${run.model})` : ''}`);
	for (const round of run.rounds) console.log(`  ${round.check ? round.check.ok ? '✓' : '✗' : '·'} ${round.did}`);
	for (const question of run.questions) console.log(`  ${question.answer === null ? '?' : '✓'} ${question.id}: ${question.text}${question.answer === null ? '' : `\n     You: ${question.answer}`}`);
	const good = run.checkpoints.filter(point => point.ok).at(-1); if (good && !live.includes(run.state)) console.log(`Last good checkpoint: ${good.number}. Go back to it with: cstate night back ${run.id} ${good.number}`);
}
function begin(run) { const log = fs.openSync(path.join(folderOf(run.id), 'log.txt'), 'a', 0o600); const child = spawn(process.execPath, [entry, 'night', '_go', run.id], { detached: true, stdio: ['ignore', log, log] }); child.unref(); write({ ...run, state: 'working', reason: null, ended_at: null, pid: child.pid }); }

export function registerNight(program) {
	const night = program.command('night').description('An agent works while you sleep, with a spend cap, tests and checkpoints');
	const each = (value, all) => [...all, value];
	const setup = command => command.option('--folder <path>', 'The project (default: this folder)').option('--agent <id>', 'opencode, claude or codex').option('--model <name>', 'The model')
		.option('--cap <dollars>', 'The run stops at this cost (default 5)').option('--hours <n>', 'The run stops after this time (default 10)')
		.option('--check <command>', 'A test after each round. Repeat it for more', each, []).option('--login <command>', 'A login that must work, such as "gh auth status"', each, []).option('--json', 'Print JSON');
	setup(night.command('ready')).description('Look at what can stop a run: power, lid, update, logins, spend cap, checkpoint').action(options => { const state = ready(choose(options)); if (options.json) console.log(JSON.stringify(state)); else show(state); process.exitCode = state.ready ? 0 : 1; });
	setup(night.command('start')).description('Start a run').argument('<task>', 'What the agent must do, or - for stdin').option('--title <text>', 'A short name').option('--tell <when>', 'When it waits for you: now or morning', 'now').option('--anyway', 'Start although something is not ready')
		.action((task, options) => {
			const text = (task === '-' ? fs.readFileSync(0, 'utf8') : task).trim(); if (!text) throw new CStateError('Write what the agent must do.'); if (!['now', 'morning'].includes(options.tell)) throw new CStateError('--tell is now or morning.');
			const plan = choose(options), state = ready(plan), hard = state.rows.filter(row => row.state === 'stop' && ['git', 'agent', 'cap'].includes(row.id));
			if (hard.length || !state.ready && !options.anyway) { if (options.json) console.log(JSON.stringify({ error: 'Not ready yet.', ...state })); else show(state); process.exitCode = 1; return; }
			const busy = list().find(run => live.includes(run.state) && run.folder === plan.folder); if (busy) throw new CStateError(`A run already works in this folder: ${busy.id}.`);
			const run = write({ id: newId(), title: options.title || text.split('\n')[0].slice(0, 80), task: text, folder: plan.folder, agent: plan.agent.id, model: plan.agent.model, cap: plan.cap, minutes: plan.minutes, check: plan.check, tell: options.tell, state: 'working', reason: null, note: null, spent: 0, files: 0, rounds: [], questions: [], checkpoints: [], started_at: new Date().toISOString(), ended_at: null, waiting_since: null, resume_at: null, alert_at: null, pid: null });
			begin(run); if (options.json) console.log(JSON.stringify(read(run.id))); else console.log(`${run.id} works. You can close this window. In the morning: cstate night report`);
		});
	night.command('_go', { hidden: true }).argument('<id>').action(async id => {
		const run = read(id), agent = detect(settings(), process.env, { versions: false }).find(item => item.id === run.agent); if (!agent) { write({ ...run, state: 'stopped', reason: `${run.agent} is not on this computer any more.`, ended_at: new Date().toISOString(), pid: null }); return; }
		// The Mac stays awake for exactly as long as this program lives.
		if (process.platform === 'darwin') spawn('caffeinate', ['-i', '-s', '-w', String(process.pid)], { stdio: 'ignore', detached: true }).unref();
		const { supervise } = await import('../night/run.js'); await supervise(run, { agent: run.model && !agent.model ? { ...agent, model: run.model } : agent }); process.exit(0);
	});
	night.command('list', { isDefault: true }).description('The runs, newest first').option('--json', 'Print JSON').action(options => { const all = list(); if (options.json) return console.log(JSON.stringify({ runs: all })); if (!all.length) return console.log('No runs yet. Start one with: cstate night start "…"'); for (const run of all.slice(0, 20)) console.log(line(run)); });
	night.command('show').description('One run: what it did, what it asks, what it cost').argument('[id]', 'The run', 'last').option('--json', 'Print JSON').action((id, options) => { const run = one(id); if (options.json) console.log(JSON.stringify(run)); else detail(run); });
	night.command('report').description('The morning report: what is done, what stopped, why, and what it cost').option('--json', 'Print JSON').action(options => {
		const since = Date.now() - 20 * 3600_000, all = list().filter(run => live.includes(run.state) || Date.parse(run.ended_at || run.started_at) > since); if (options.json) return console.log(JSON.stringify({ runs: all }));
		if (!all.length) return console.log('Nothing ran in the last 20 hours.');
		const done = all.filter(run => run.state === 'done').length; console.log(`${done} of ${all.length} done. $${all.reduce((sum, run) => sum + run.spent, 0).toFixed(2)} spent.\n`);
		for (const run of all) { console.log(line(run)); if (run.reason) console.log(`    ${run.reason}`); }
	});
	night.command('answer').description('Answer a question of a run').argument('<id>', 'The run').argument('<question>', 'Its question, such as q1').argument('<text>', 'Your answer').action((id, question, text) => {
		const run = one(id), found = run.questions.find(item => item.id === question); if (!found) throw new CStateError('This question does not exist.'); if (found.answer !== null || answers(run.id)[question]) throw new CStateError('This question has an answer already.');
		leave(run.id, `answer-${question}.json`, { text, at: new Date().toISOString() }); console.log(live.includes(run.state) ? 'The agent gets your answer in the next round.' : `Kept. Go on with: cstate night resume ${run.id}`);
	});
	night.command('stop').description('Stop a run. The files stay as they are').argument('<id>', 'The run').action(id => { const run = one(id); if (!live.includes(run.state)) throw new CStateError('This run has ended.'); leave(run.id, 'stop.json', {}); console.log('It stops now.'); });
	night.command('resume').description('Go on with a run that stopped').argument('<id>', 'The run').option('--cap <dollars>', 'A new spend cap').option('--hours <n>', 'More time from now (default 10)').action((id, options) => {
		const run = one(id); if (live.includes(run.state)) throw new CStateError('This run works already.'); const cap = Number(options.cap ?? run.cap); if (!(cap > run.spent)) throw new CStateError(`It has spent $${run.spent.toFixed(2)}. Give a higher --cap.`);
		if (list().some(other => live.includes(other.state) && other.folder === run.folder)) throw new CStateError('Another run works in this folder.');
		fs.rmSync(path.join(folderOf(run.id), 'stop.json'), { force: true }); const spent = (Date.now() - Date.parse(run.started_at)) / 60_000; begin({ ...run, cap, minutes: Math.round(spent + Number(options.hours ?? 10) * 60) }); console.log(`${run.id} goes on.`);
	});
	night.command('back').description('Bring the files back to a checkpoint. The branch does not move').argument('<id>', 'The run').argument('<number>', 'The checkpoint. 1 is the state before the run').action((id, number) => {
		const run = one(id), point = run.checkpoints.find(item => String(item.number) === number); if (live.includes(run.state)) throw new CStateError('Stop the run first.'); if (!point) throw new CStateError(`Checkpoints: 1 to ${run.checkpoints.length}.`);
		// What is there now is kept too, so this step can be undone.
		const next = run.checkpoints.length + 1, now = keep(run.folder, run.id, next); write({ ...run, checkpoints: [...run.checkpoints, { number: next, commit: now, at: new Date().toISOString(), ok: null }] });
		back(run.folder, now, point.commit); console.log(`The files are at checkpoint ${number}. To undo this: cstate night back ${run.id} ${next}`);
	});
}
