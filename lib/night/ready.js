// "Ready for the night?": what can stop a run while nobody looks. Each line is ok, a warning, or a stop.
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import { top, git } from './checkpoint.js';
import { sandboxHelp, sandboxKind } from '../runner/sandbox.js';

const ask = (command, args, timeout = 8000) => { const answer = spawnSync(command, args, { encoding: 'utf8', timeout, input: '' }); return { ok: answer.status === 0, text: `${answer.stdout || ''}${answer.stderr || ''}`, missing: Boolean(answer.error) }; };
const signIns = { claude: ['auth', 'status'], codex: ['login', 'status'] };

export function ready({ folder, agent, cap, minutes, check = [], logins = [] }, tools = { ask, platform: process.platform }) {
	const rows = [], row = (id, title, state, note) => rows.push({ id, title, state, note });
	if (tools.platform === 'darwin') {
		const power = tools.ask('pmset', ['-g', 'batt']).text, percent = Number(power.match(/(\d+)%/)?.[1]);
		if (/AC Power/.test(power)) row('power', 'Power', 'ok', 'Connected'); else row('power', 'Power', 'stop', `On battery${Number.isFinite(percent) ? `, ${percent}%` : ''}. Connect the charger.`);
		if (/InternalBattery/.test(power)) {
			const closed = /"AppleClamshellState" = Yes/.test(tools.ask('ioreg', ['-r', '-k', 'AppleClamshellState', '-d', '4']).text);
			row('lid', 'Lid', closed ? 'warn' : 'ok', closed ? 'Closed. The Mac sleeps when the display is taken away.' : 'Open. Leave it open.');
		}
		const settings = name => tools.ask('defaults', ['read', '/Library/Preferences/com.apple.SoftwareUpdate', name]).text.trim();
		const waiting = [...settings('RecommendedUpdates').matchAll(/"Display Name" = "?([^";\n]+)/g)].map(match => match[1]).filter(name => /macOS|security response/i.test(name)); // The others do not restart the Mac.
		const alone = settings('AutomaticallyInstallMacOSUpdates') === '1';
		if (waiting.length && alone) row('update', 'System update', 'stop', `${waiting[0]} can restart this Mac tonight. Install it now, or turn automatic installs off.`);
		else row('update', 'System update', waiting.length ? 'warn' : 'ok', waiting.length ? `${waiting[0]} waits. It does not install by itself.` : 'Nothing waits');
	}
	const root = top(folder);
	if (!root) row('git', 'Checkpoint', 'stop', 'This folder has no Git history, so there is no way back. Run git init first.');
	else {
		const busy = ['MERGE_HEAD', 'rebase-merge', 'rebase-apply', 'CHERRY_PICK_HEAD'].some(name => fs.existsSync(git(folder, ['rev-parse', '--path-format=absolute', '--git-path', name])));
		const open = git(folder, ['status', '--porcelain']).split('\n').filter(Boolean).length;
		row('git', 'Checkpoint', busy ? 'stop' : 'ok', busy ? 'A merge or a rebase is open. Finish it first.' : open ? `Is made at the start, with your ${open} changed file${open === 1 ? '' : 's'}` : 'Is made at the start');
	}
	try { const free = fs.statfsSync(folder), gb = free.bavail * free.bsize / 1e9; row('disk', 'Free space', gb < 5 ? 'stop' : gb < 15 ? 'warn' : 'ok', `${gb.toFixed(0)} GB`); } catch { /* This system does not say it. */ }
	if (!agent) row('agent', 'Agent', 'stop', 'There is no agent on this computer. Install opencode, Claude Code or Codex.');
	else {
		const words = signIns[agent.id], answer = words && tools.ask(agent.bin, words, 20000);
		const out = answer && (!answer.ok || /not logged in|"loggedIn":\s*false/i.test(answer.text)) && !/unknown command|unrecognized/i.test(answer.text);
		row('agent', agent.name, out ? 'stop' : 'ok', out ? 'Is not signed in' : words ? 'Signed in' : 'Found');
	}
	for (const login of logins) { const good = tools.ask('/bin/sh', ['-c', login], 20000).ok; row(`login:${login}`, 'Login', good ? 'ok' : 'stop', good ? login : `“${login}” does not work. Sign in first.`); }
	const counts = agent && agent.kind !== 'codex' && agent.kind !== 'custom' && !agent.local;
	row('cap', 'Spend cap', cap > 0 ? counts || agent?.local ? 'ok' : 'warn' : 'stop', cap > 0 ? agent?.local ? 'A local model costs nothing' : counts ? `The run stops at $${cap}` : `${agent?.name || 'This agent'} does not tell its cost. The time limit of ${Math.round(minutes / 60)} hours stops it.` : 'Set one, such as --cap 5');
	if (!sandboxKind()) row('sandbox', 'Sandbox', 'warn', `The agent and the tests can change files outside of the folder. ${sandboxHelp()}`);
	row('check', 'Test after each step', check.length ? 'ok' : 'warn', check.length ? `${check.join(', ')}. Runs without the internet and without your keys` : 'None. Nothing notices a broken change. Add --check "npm test"');
	return { ready: !rows.some(item => item.state === 'stop'), rows };
}
