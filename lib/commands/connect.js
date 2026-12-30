import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createClient, CStateError } from '../agent/client.js';
import { localConfig } from '../agent/local.js';

// `cstate connect claude-code`: adds the MCP server of cState to an AI app on this computer. The Mac app uses the same command.
// The settings of the app hold only the name of the agent, never a token.

const home = os.homedir(), mac = process.platform === 'darwin';
const entry = fileURLToPath(new URL('../../bin/cstate.js', import.meta.url));
/** Apps from the Dock have a short PATH, so the full path of Node goes in. */
export const command = name => [process.execPath, entry, 'mcp', '--agent', name];
const settings = path.join(process.env.XDG_CONFIG_HOME || path.join(home, '.config'), 'opencode');

// `run`: the app has its own command for this. `file`: the app reads a JSON file.
export const apps = [
	{ id: 'claude-code', name: 'Claude Code', program: 'claude', run: { add: words => ['mcp', 'add', '--scope', 'user', 'cstate', '--', ...words], remove: ['mcp', 'remove', '--scope', 'user', 'cstate'] }, file: path.join(home, '.claude.json'), at: 'mcpServers' },
	{ id: 'codex', name: 'Codex', program: 'codex', run: { add: words => ['mcp', 'add', 'cstate', '--', ...words], remove: ['mcp', 'remove', 'cstate'] }, toml: path.join(process.env.CODEX_HOME || path.join(home, '.codex'), 'config.toml') },
	{ id: 'opencode', name: 'OpenCode', program: 'opencode', file: ['opencode.json', 'opencode.jsonc'].map(name => path.join(settings, name)).find(file => fs.existsSync(file)) || path.join(settings, 'opencode.json'), at: 'mcp', entry: words => ({ type: 'local', command: words, enabled: true }) },
	{ id: 'claude', name: 'Claude', folder: mac ? path.join(home, 'Library/Application Support/Claude') : path.join(home, '.config/Claude'), file: path.join(mac ? path.join(home, 'Library/Application Support/Claude') : path.join(home, '.config/Claude'), 'claude_desktop_config.json'), at: 'mcpServers', restart: true },
	{ id: 'cursor', name: 'Cursor', folder: path.join(home, '.cursor'), file: path.join(home, '.cursor/mcp.json'), at: 'mcpServers' },
];
const same = (a, b) => a.toLowerCase() === b.trim().toLowerCase();
const find = program => (process.env.PATH ?? '').split(path.delimiter).filter(Boolean).map(folder => path.join(folder, program)).find(file => { try { fs.accessSync(file, fs.constants.X_OK); return true; } catch { return false; } });
const read = file => { try { return fs.readFileSync(file, 'utf8'); } catch (error) { if (error.code === 'ENOENT') return null; throw new CStateError(`Cannot read ${file}: ${error.code}.`); } };
function json(app) {
	const text = read(app.file);
	if (text === null || !text.trim()) return {};
	let value;
	try { value = JSON.parse(text); } catch { throw new CStateError(`${app.file} has comments or is not valid JSON, so cState did not change it. Add this to "${app.at}" yourself: ${JSON.stringify({ cstate: shape(app) })}`); }
	if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new CStateError(`${app.file} is not a settings file.`);
	return value;
}
const shape = app => { const words = command(app.name); return app.entry ? app.entry(words) : { command: words[0], args: words.slice(1) }; };
const present = app => app.program ? !!find(app.program) : fs.existsSync(app.folder);
/** The words of the cState entry in the settings of an app, or null. */
function current(app) {
	if (app.toml) { const block = /^\[mcp_servers\.(?:cstate|"cstate")\]\s*\n((?:(?!\[).*\n?)*)/m.exec(read(app.toml) || ''); return block ? block[1] : null; }
	let found; try { found = json(app)[app.at]?.cstate; } catch { return null; }
	return found ? JSON.stringify(found) : null;
}
/** `other`: an entry with this name that starts another copy of cstate, or something else. An entry of `cstate-monitor connect` counts as connected. */
const own = found => { const program = /"([^"]*\/cstate-monitor[^"/]*)"/.exec(found)?.[1]; return !!program && fs.existsSync(program); };
function state(app) { const found = current(app); return !found ? 'none' : found.includes(JSON.stringify(entry).slice(1, -1)) || own(found) ? 'connected' : 'other'; }

function write(file, value) {
	// A link to a folder of dotfiles stays a link.
	let target = file; try { target = fs.realpathSync(file); } catch { fs.mkdirSync(path.dirname(file), { recursive: true }); }
	const mode = fs.existsSync(target) ? fs.statSync(target).mode & 0o777 : 0o600, draft = `${target}.cstate-${process.pid}`;
	const old = read(target), indent = /^([ \t]+)"/m.exec(old || '')?.[1] || '  ';
	try { fs.writeFileSync(draft, JSON.stringify(value, null, indent) + '\n', { mode }); fs.renameSync(draft, target); }
	finally { fs.rmSync(draft, { force: true }); }
}
function run(app, args) {
	const { status, stderr, stdout, error } = spawnSync(find(app.program), args, { encoding: 'utf8', timeout: 60000 });
	if (error || status !== 0) throw new CStateError(`${app.name} did not take the change: ${(stderr || stdout || error?.message || '').trim().split('\n').at(-1)}`);
}
/** What `connect` changes, for a person to read first. */
function plan(app, remove) {
	const quote = words => words.map(word => /^[\w@%+=:,./-]+$/.test(word) ? word : `'${word.replaceAll("'", `'\\''`)}'`).join(' ');
	return app.run ? `${app.program} ${quote(remove ? app.run.remove : app.run.add(command(app.name)))}` : remove ? `${app.file}: remove "cstate" from "${app.at}"` : `${app.file}: add to "${app.at}": ${JSON.stringify({ cstate: shape(app) })}`;
}
const listed = id => apps.find(one => [one.id, one.name].some(name => same(name, id)));
const known = id => { const app = listed(id); if (!app) throw new CStateError(`cState can connect: ${apps.map(one => one.id).join(', ')}.`); return app; };
const engine = () => { const local = localConfig(); return local && createClient(local); };
async function agents() { try { return (await engine()?.request('GET', '/v1/agents'))?.agents || []; } catch { return []; } }

/** An agent that a person named (`cstate mcp --agent "Fixer 1"`). It is not in the settings of an app, so only its access changes. */
async function named(id) {
	const client = engine();
	if (!client) throw new CStateError('No monitors run on this computer, so no agent has access here.');
	const all = (await client.request('GET', '/v1/agents'))?.agents || [], agent = all.find(one => same(one.name, id));
	if (agent) return { client, agent };
	const others = all.filter(one => !one.endedAt && !listed(one.name)).map(one => one.name);
	throw new CStateError(`No agent has the name ${id.trim()}. Apps: ${apps.map(one => one.id).join(', ')}.${others.length ? ` Agents: ${others.join(', ')}.` : ''}`);
}
/** Gives an agent its access back after a person ended it. */
async function restore(id) {
	const { client, agent } = await named(id);
	if (agent.endedAt) await client.request('POST', '/v1/agents', { name: agent.name, again: true });
	return agent;
}
/** The next call of this agent is refused, and its open requests end. */
async function end(id) {
	const { client, agent } = await named(id);
	if (!agent.endedAt) await client.request('DELETE', `/v1/agents/${agent.id}`);
	return agent;
}

export async function connect(id, { replace = false } = {}) {
	const app = known(id), now = state(app);
	if (!present(app)) throw new CStateError(`${app.name} is not on this computer.`);
	if (now === 'other' && !replace) throw new CStateError(`${app.name} has another server with the name cstate. To replace it, add --replace.`);
	// An access that a person ended comes back only here, because this is the choice of a person.
	try { await engine()?.request('POST', '/v1/agents', { name: app.name, again: true }); } catch (error) { if (error.status !== 404 && !error.unreachable) throw error; }
	if (now !== 'connected' || replace) {
		if (app.run) { if (now !== 'none') run(app, app.run.remove); run(app, app.run.add(command(app.name))); }
		else { const all = json(app); all[app.at] = { ...all[app.at], cstate: shape(app) }; write(app.file, all); }
	}
	if (state(app) !== 'connected') throw new CStateError(`${app.name} did not keep the change.`);
	return app;
}
export async function disconnect(id) {
	const app = known(id), now = state(app);
	if (now === 'other') throw new CStateError(`The server cstate in ${app.name} is not from this copy of cState, so it stays.`);
	if (now === 'connected') {
		if (app.run) run(app, app.run.remove);
		else { const all = json(app); delete all[app.at].cstate; write(app.file, all); }
	}
	// The token ends too, so a session that still runs loses its access now.
	const agent = (await agents()).find(one => one.name.toLowerCase() === app.name.toLowerCase() && !one.endedAt);
	if (agent) await engine().request('DELETE', `/v1/agents/${agent.id}`);
	return app;
}
export async function connections() {
	const known = await agents();
	return apps.filter(app => present(app) || state(app) !== 'none').map(app => { const agent = known.find(one => one.name.toLowerCase() === app.name.toLowerCase()); return { id: app.id, name: app.name, state: state(app), change: plan(app), agent: agent ? { id: agent.id, monitors: agent.monitors, seenAt: agent.seenAt, ended: !!agent.endedAt } : null }; });
}

export function registerConnect(program) {
	const connectCommand = program.command('connect').description('Connect an AI app on this computer to cState: Claude Code, Codex, OpenCode, Claude or Cursor. Without a name it lists them')
		.argument('[app]', `${apps.map(app => app.id).join(', ')}, or the name of an agent whose access ended`).option('--dry-run', 'Show the change and do nothing').option('--replace', 'Replace another server with the name cstate').option('--json', 'Print JSON')
		.action(async (id, options) => {
			if (!id) {
				const list = await connections();
				if (options.json) return console.log(JSON.stringify(list, null, '\t'));
				const others = (await agents()).filter(one => !listed(one.name));
				if (!list.length && !others.length) return console.log(`No AI app found. cState can connect: ${apps.map(app => app.name).join(', ')}.`);
				for (const one of list) console.log(`${one.id.padEnd(13)} ${{ connected: one.agent?.ended ? 'access ended' : 'connected', none: 'not connected', other: 'another server has the name cstate' }[one.state]}`);
				for (const one of others) console.log(`${one.name.padEnd(13)} ${one.endedAt ? 'access ended' : 'connected'}`);
				return;
			}
			if (!listed(id)) {
				const agent = options.dryRun ? (await named(id)).agent : await restore(id), change = agent.endedAt ? `Give ${agent.name} its access back` : `${agent.name} has access already`;
				if (options.dryRun) return console.log(options.json ? JSON.stringify({ change }) : change);
				return console.log(options.json ? JSON.stringify({ id: agent.name, state: 'connected' }) : agent.endedAt ? `${agent.name} has access again. Start it again to use it.` : `${change}.`);
			}
			if (options.dryRun) { const app = known(id); return console.log(options.json ? JSON.stringify({ change: plan(app) }) : plan(app)); }
			const app = await connect(id, options);
			console.log(options.json ? JSON.stringify({ id: app.id, state: 'connected' }) : `${app.name} is connected. ${app.restart ? `Quit ${app.name} and open it again.` : 'New sessions can use it.'}`);
		});
	program.command('disconnect').description('Take the access of an AI app or an agent on this computer away').argument('<app-or-agent>', `${apps.map(app => app.id).join(', ')}, or the name of an agent, such as "Fixer 1"`).option('--dry-run', 'Show the change and do nothing').option('--json', 'Print JSON')
		.action(async (id, options) => {
			if (!listed(id)) {
				const agent = options.dryRun ? (await named(id)).agent : await end(id), change = agent.endedAt ? `${agent.name} has no access already` : `End the access of ${agent.name}`;
				if (options.dryRun) return console.log(options.json ? JSON.stringify({ change }) : change);
				return console.log(options.json ? JSON.stringify({ id: agent.name, state: 'none' }) : `${agent.name} has no access to cState any more. To give it back: cstate connect "${agent.name}"`);
			}
			if (options.dryRun) { const app = known(id); return console.log(options.json ? JSON.stringify({ change: plan(app, true) }) : plan(app, true)); }
			const app = await disconnect(id);
			console.log(options.json ? JSON.stringify({ id: app.id, state: 'none' }) : `${app.name} has no access to cState any more.`);
		});
	return connectCommand;
}
