// The agents that a runner can use. opencode comes first, because it works with any model, local ones included.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { agentEnv, run, sandboxKind, tail, which, wrap } from './sandbox.js';
import { known } from './config.js';

const names = { opencode: 'opencode', claude: 'Claude Code', codex: 'Codex' };
const homeFile = (...parts) => path.join(os.homedir(), ...parts);
// What each agent needs for itself: its sign-in, its settings and its history.
const own = {
	opencode: { read: [homeFile('.config/opencode')], write: [homeFile('.local/share/opencode'), homeFile('.local/state/opencode'), homeFile('.cache/opencode')] },
	claude: { read: [homeFile('Library/Keychains')], write: [homeFile('.claude'), homeFile('.claude.json'), homeFile('.claude.json.lock'), homeFile('.cache/claude'), homeFile('Library/Caches/claude-cli-nodejs')] },
	codex: { read: [], write: [homeFile('.codex')] }, custom: { read: [], write: [] },
};

// Without the versions it is quick: asking for one starts the agent, and that can take seconds.
export function detect(config, env = process.env, { versions = true } = {}) {
	const wanted = config.agents ?? known.map(id => ({ id, kind: id, model: null, local: false, oss: null, env: [], run: null, write: [] }));
	return wanted.map(agent => {
		const bin = which(agent.kind === 'custom' ? agent.run[0] : agent.id, env); if (!bin) return null;
		const answer = agent.kind === 'custom' || !versions ? null : spawnSync(bin, ['--version'], { encoding: 'utf8', timeout: 10000, input: '' });
		return { ...agent, bin, name: names[agent.id] || agent.id, version: answer?.stdout?.match(/\d+\.\d+[\w.-]*/)?.[0] || null };
	}).filter(Boolean);
}

// opencode reads this last, so it wins over every other setting. Everything is denied unless it is named here.
const opencodeConfig = ({ report, request }) => JSON.stringify({ share: 'disabled', autoupdate: false, permission: { '*': 'deny', read: { '*': 'allow', '*.env': 'deny', '*.env.*': 'deny', '*.env.example': 'allow' }, glob: 'allow', grep: 'allow', list: 'allow', todowrite: 'allow', edit: report ? { '*': 'deny', [report]: 'allow', [`**/${report}`]: 'allow' } : 'allow', bash: request ? { '*': 'deny', 'cstate-request *': 'allow' } : 'deny', webfetch: 'deny', websearch: 'deny', external_directory: 'deny', question: 'deny', task: 'deny', skill: 'deny' } });

function plan(agent, { report, request, budget, lastFile, taskFile, tmp }) {
	const model = agent.model;
	if (agent.kind === 'opencode') return { argv: [agent.bin, 'run', '--pure', '--format', 'json', ...(model ? ['--model', model] : [])], env: { OPENCODE_CONFIG_CONTENT: opencodeConfig({ report, request }), OPENCODE_DISABLE_PROJECT_CONFIG: '1', OPENCODE_DISABLE_CLAUDE_CODE: '1', OPENCODE_DISABLE_EXTERNAL_SKILLS: '1', OPENCODE_DISABLE_AUTOUPDATE: '1', OPENCODE_DISABLE_LSP_DOWNLOAD: '1' } };
	if (agent.kind === 'claude') return { argv: [agent.bin, '--print', '--restricted', '--strict-mcp-config', '--no-session-persistence', '--output-format', 'json', '--permission-mode', report ? 'dontAsk' : 'acceptEdits', '--tools', request ? 'Read,Edit,Write,Glob,Grep,Bash' : 'Read,Edit,Write,Glob,Grep', ...(report ? ['--allowedTools', [`Edit(${report})`, `Write(${report})`, ...(request ? ['Bash(cstate-request:*)'] : [])].join(',')] : []), ...(budget > 0 ? ['--max-budget-usd', String(budget)] : []), ...(model ? ['--model', model] : [])], env: { CLAUDE_CODE_TMPDIR: tmp } };
	// Codex brings its own sandbox: it writes only in the folder and has no network. A sandbox inside a sandbox does not start.
	if (agent.kind === 'codex') return { bare: true, argv: [agent.bin, 'exec', '--sandbox', 'workspace-write', '--ephemeral', '--ignore-user-config', '--ignore-rules', '--skip-git-repo-check', '--json', '--output-last-message', lastFile, ...(agent.oss ? ['--oss', '--local-provider', agent.oss] : []), ...(model ? ['--model', model] : []), '-'], env: {} };
	return { argv: [agent.bin, ...agent.run.slice(1).map(part => part.replaceAll('{task_file}', taskFile).replaceAll('{model}', model || ''))], env: {} };
}

const lines = text => text.split('\n').flatMap(line => { try { return line.startsWith('{') ? [JSON.parse(line)] : []; } catch { return []; } });
function read(agent, result, lastFile) {
	if (agent.kind === 'opencode') {
		const rows = lines(result.out), texts = rows.filter(row => row.type === 'text').map(row => row.part?.text).filter(Boolean), failed = rows.find(row => row.type === 'error');
		const cost = rows.filter(row => row.type === 'step_finish').reduce((sum, row) => sum + (Number(row.part?.cost) || 0), 0);
		return { summary: texts.at(-1), cost: rows.some(row => row.type === 'step_finish') ? cost : null, error: failed ? failed.error?.data?.message || failed.error?.name || 'opencode reported an error.' : null };
	}
	if (agent.kind === 'claude') { const row = lines(result.out).at(-1); return { summary: row?.result, cost: row?.total_cost_usd ?? null, model: row?.modelUsage ? Object.keys(row.modelUsage)[0] : null, error: row?.is_error ? String(row.result || row.subtype || 'Claude Code reported an error.') : null }; }
	if (agent.kind === 'codex') { const failed = lines(result.out).find(row => /error|failed/.test(row.type || '')); let summary; try { summary = fs.readFileSync(lastFile, 'utf8'); } catch { /* it wrote none */ } return { summary, cost: null, error: summary ? null : failed?.message || failed?.error?.message || null }; }
	return { summary: tail(result.out, 2000), cost: null, error: null };
}
const doing = row => { const part = row.part || {}, file = part.state?.input?.filePath || part.state?.input?.path; return row.type === 'tool_use' ? `${{ read: 'Reading', edit: 'Editing', write: 'Writing', grep: 'Searching', glob: 'Searching', bash: 'Sending a request' }[part.tool] || 'Working'}${file ? ' ' + path.basename(file) : ''}` : null; };

// Lets one agent work in one folder. It can read and change files there, and nothing else.
export async function work(agent, { task, folder, dirs, locked, report, request, budget, minutes, signal, sandbox = true, note = () => {} }) {
	const lastFile = path.join(dirs.tmp, 'last-message.txt'), taskFile = path.join(dirs.tmp, 'task.md'), needs = own[agent.kind];
	fs.rmSync(lastFile, { force: true }); fs.writeFileSync(taskFile, task);
	const { argv, env, bare } = plan(agent, { report, request, budget, lastFile, taskFile, tmp: dirs.tmp });
	const wrapped = bare || !sandbox || !sandboxKind() ? argv : wrap(argv, { write: [folder, dirs.tmp, ...needs.write, ...agent.write], read: [...needs.read, path.dirname(agent.bin), ...(agent.run || []).filter(item => path.isAbsolute(item) && fs.statSync(item, { throwIfNoEntry: false })?.isFile()), ...(request ? [request.folder] : [])], locked, network: 'all', keychain: agent.kind === 'claude' });
	const surroundings = { ...agentEnv(agent.env, dirs), ...env }; if (request) surroundings.PATH = `${request.folder}${path.delimiter}${surroundings.PATH}`;
	// opencode has no spending limit of its own, so the runner counts and stops it.
	let rest = '', spent = 0, over = false, silent = false, heard = Date.now(); const limit = new AbortController(), stop = () => limit.abort(); signal?.addEventListener('abort', stop, { once: true }); if (signal?.aborted) stop();
	// opencode and Codex report every step. When a model stops in the middle, nothing comes any more, so the next agent gets its turn. A local model may think longer.
	const patience = (agent.local ? 15 : agent.kind === 'codex' ? 8 : 4) * 60000, clock = ['opencode', 'codex'].includes(agent.kind) ? setInterval(() => { if (Date.now() - heard > patience) { silent = true; stop(); } }, 5000) : null;
	const watch = (text, kind) => {
		heard = Date.now();
		if (kind !== 'out' || agent.kind !== 'opencode') return;
		rest += text; const parts = rest.split('\n'); rest = parts.pop();
		for (const row of lines(parts.join('\n'))) { const words = doing(row); if (words) note(`${agent.name}: ${words}`); if (row.type === 'step_finish') spent += Number(row.part?.cost) || 0; }
		if (budget > 0 && spent > budget && !over) { over = true; stop(); }
	};
	const result = await run(wrapped, { cwd: folder, env: surroundings, input: task, minutes, signal: limit.signal, onData: watch }); clearInterval(clock); signal?.removeEventListener('abort', stop);
	const answer = read(agent, result, lastFile);
	// Only the end of a long output is kept. The count from the live steps is whole.
	if (spent > 0) answer.cost = Math.max(spent, answer.cost || 0);
	const error = silent ? `${agent.name} went quiet for ${patience / 60000} minutes.` : over ? `${agent.name} reached the limit of $${budget}.` : result.ended === 'timeout' ? `${agent.name} did not finish in ${minutes} minutes.` : result.ended ? 'Stopped.' : answer.error || (result.code === 0 ? null : tail(result.err || result.out, 400) || `${agent.name} ended with code ${result.code}.`);
	return { ok: !error, error, stopped: result.ended === 'stopped' && !over && !silent, summary: tail(answer.summary || '', 1500), cost_cents: answer.cost === null || answer.cost === undefined ? null : Math.ceil(answer.cost * 100), model: agent.model || answer.model || null, ms: result.ms };
}

// For an agent that a person works with: it opens in a terminal window on this Mac, with the task as the first message.
export function openLine(agent, taskFile) {
	const quoted = value => `'${String(value).replace(/'/g, `'\\''`)}'`, task = `"$(cat ${quoted(taskFile)})"`, model = agent.model ? ` --model ${quoted(agent.model)}` : '';
	if (agent.kind === 'opencode') return `${quoted(agent.bin)}${model} --prompt ${task}`;
	if (agent.kind === 'claude' || agent.kind === 'codex') return `${quoted(agent.bin)}${model} ${task}`;
	return [agent.bin, ...agent.run.slice(1).map(part => part.replaceAll('{task_file}', taskFile).replaceAll('{model}', agent.model || ''))].map(quoted).join(' ');
}
