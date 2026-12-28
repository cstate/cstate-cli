// The runner file says what this computer may do for MonitorBot. Nothing outside it ever runs.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import yaml from 'js-yaml';
import { CStateError, resolveConfig } from '../agent/client.js';

const word = /^[a-z0-9][a-z0-9_.-]{0,60}$/i;
export const known = ['opencode', 'claude', 'codex'];
export const ways = ['patch', 'pr', 'push'];
// A value that goes into a command has no spaces, no quotes and no shell characters, and never looks like an option.
export const safeValue = /^(?!-)[\w.@:/+=,-]{1,200}$/;

export function places(env = process.env) {
	const home = env.CSTATE_RUNNER_HOME || path.join(os.homedir(), '.config', 'cstate');
	const cache = env.CSTATE_RUNNER_CACHE || path.join(os.homedir(), '.cache', 'cstate-runner');
	return { home, file: path.join(home, 'runner.yml'), token: path.join(home, 'runner.token'), state: path.join(home, 'runner-state.json'), lock: path.join(home, 'runner.pid'), cache, work: path.join(cache, 'work'), packages: path.join(cache, 'packages') };
}

// github.com/acme/api for every way to write that address. The same rule as in MonitorBot.
export function address(url) {
	const value = String(url || '').trim();
	const ssh = value.match(/^(?:ssh:\/\/)?(?:[\w.-]+@)?([\w.-]+\.[a-z]{2,})(?::\d+)?[:/](.+)$/i), web = value.match(/^https?:\/\/(?:[^@/]*@)?([\w.-]+)(?::\d+)?\/(.+)$/i);
	const match = web || (!value.startsWith('/') && ssh);
	return (match ? `${match[1]}/${match[2]}` : value).replace(/\/+$/, '').replace(/\.git$/, '').toLowerCase();
}

const fail = message => { throw new CStateError(`Runner file: ${message}`); };
const map = (value, where) => { if (value === undefined || value === null) return {}; if (typeof value !== 'object' || Array.isArray(value)) fail(`${where} must be a list of names with settings.`); return value; };
const only = (value, keys, where) => { for (const key of Object.keys(value)) if (!keys.includes(key)) fail(`${where} has an unknown setting "${key}". Known: ${keys.join(', ')}.`); };
const texts = (value, where) => { const list = value === undefined || value === null ? [] : Array.isArray(value) ? value : [value]; if (!list.every(item => typeof item === 'string' && item)) fail(`${where} must be a list of texts.`); return list; };
const text = (value, where) => { if (typeof value !== 'string' || !value.trim()) fail(`${where} must be a text.`); return value.trim(); };
const number = (value, low, high, where) => { if (typeof value !== 'number' || !(value >= low && value <= high)) fail(`${where} must be a number from ${low} to ${high}.`); return value; };
const flag = (value, where) => { if (typeof value !== 'boolean') fail(`${where} must be true or false.`); return value; };
const untilde = value => value.replace(/^~(?=\/|$)/, os.homedir());

function parseAgent(entry) {
	const item = typeof entry === 'string' ? { id: entry } : entry;
	if (!item || typeof item !== 'object' || !word.test(item.id || '')) fail('each agent needs an id, for example opencode.');
	only(item, ['id', 'model', 'local', 'env', 'run', 'write', 'oss'], `agent ${item.id}`);
	if (!known.includes(item.id) && !item.run) fail(`agent ${item.id} needs "run": a list with the program and its options.`);
	const run = item.run === undefined ? null : texts(item.run, `agent ${item.id}: run`);
	return { id: item.id, kind: run ? 'custom' : item.id, model: item.model ? text(item.model, `agent ${item.id}: model`) : null, local: item.local === true || !!item.oss || /^(lmstudio|ollama|llama)/.test(item.model || ''), oss: item.oss ? text(item.oss, `agent ${item.id}: oss`) : null, env: texts(item.env, `agent ${item.id}: env`), run, write: texts(item.write, `agent ${item.id}: write`).map(untilde) };
}

function parseRepo(name, entry) {
	const where = `repository ${name}`, item = map(entry, where);
	only(item, ['url', 'deliver', 'setup', 'checks', 'network', 'env', 'read', 'folder', 'protect', 'agent', 'minutes', 'log', 'open'], where);
	const deliver = item.deliver === undefined ? ['patch'] : texts(item.deliver, `${where}: deliver`);
	if (!deliver.every(way => ways.includes(way))) fail(`${where}: deliver lists patch, pr or push.`);
	const checks = Object.entries(map(item.checks, `${where}: checks`)).map(([id, run]) => ({ name: id, run: text(run, `${where}: check ${id}`) }));
	return { name, log: item.log ? text(item.log, `${where}: log`) : null, url: text(item.url, `${where}: url`), address: address(item.url), deliver: [...new Set(['patch', ...deliver])], setup: item.setup ? text(item.setup, `${where}: setup`) : null, checks, network: item.network === undefined ? false : flag(item.network, `${where}: network`), env: texts(item.env, `${where}: env`), read: texts(item.read, `${where}: read`).map(untilde),
		folder: item.folder ? path.resolve(untilde(text(item.folder, `${where}: folder`))) : null, protect: texts(item.protect, `${where}: protect`), agent: item.agent ? text(item.agent, `${where}: agent`) : null, minutes: item.minutes === undefined ? 15 : number(item.minutes, 1, 240, `${where}: minutes`),
		open: item.open === undefined ? false : flag(item.open, `${where}: open`) };
}

function parseCommand(name, entry) {
	const where = `command ${name}`, item = map(entry, where);
	if (!word.test(name)) fail(`${where}: a name has letters, digits, dots and dashes.`);
	only(item, ['title', 'run', 'undo', 'params', 'server', 'phase', 'minutes'], where);
	const params = Object.entries(map(item.params, `${where}: params`)).map(([id, rule]) => {
		if (!word.test(id)) fail(`${where}: parameter ${id} has a wrong name.`);
		if (Array.isArray(rule)) { const values = rule.map(String); if (!values.length || !values.every(value => safeValue.test(value))) fail(`${where}: parameter ${id} lists values without spaces or shell characters.`); return { id, values, pattern: null }; }
		let pattern; try { pattern = new RegExp(`^(?:${text(rule, `${where}: parameter ${id}`)})$`); } catch { fail(`${where}: parameter ${id} is not a valid pattern.`); }
		return { id, values: null, pattern };
	});
	const run = text(item.run, `${where}: run`), undo = item.undo ? text(item.undo, `${where}: undo`) : null;
	for (const [, id] of `${run} ${undo || ''}`.matchAll(/\{([a-z0-9_.-]+)\}/gi)) if (!params.some(param => param.id === id)) fail(`${where} uses {${id}}. Say under "params" which values it may have.`);
	if (item.phase && !['contain', 'fix', 'ship', 'undo'].includes(item.phase)) fail(`${where}: phase is contain, fix, ship or undo.`);
	return { name, title: item.title ? text(item.title, `${where}: title`) : name, run, undo, params, server: item.server ? text(item.server, `${where}: server`) : null, phase: item.phase || 'fix', minutes: item.minutes === undefined ? 30 : number(item.minutes, 1, 240, `${where}: minutes`) };
}

export function parse(source) {
	let raw; try { raw = yaml.load(source) ?? {}; } catch (error) { fail(`not valid YAML. ${error.reason || error.message}${error.mark ? ` (line ${error.mark.line + 1})` : ''}`); }
	if (typeof raw !== 'object' || Array.isArray(raw)) fail('it must have settings at the top.');
	only(raw, ['url', 'agents', 'repos', 'commands', 'servers', 'live_tests', 'sandbox', 'budget_usd', 'terminal', 'open'], 'it');
	if (raw.sandbox !== undefined && !['on', 'off', true, false].includes(raw.sandbox)) fail('sandbox is on or off.');
	const servers = Object.entries(map(raw.servers, 'servers')).map(([name, entry]) => {
		if (!word.test(name)) fail(`server ${name}: a name has letters, digits, dots and dashes.`);
		const item = typeof entry === 'string' ? { ssh: entry } : map(entry, `server ${name}`); only(item, ['ssh', 'every'], `server ${name}`);
		const ssh = text(item.ssh ?? name, `server ${name}: ssh`); if (!/^(?!-)[\w.@:-]+$/.test(ssh)) fail(`server ${name}: ssh is a host name from your SSH settings, or user@host.`);
		return { name, ssh, every: item.every === undefined ? 15 : number(item.every, 5, 1440, `server ${name}: every`) };
	});
	return { url: raw.url ? text(raw.url, 'url') : null, agents: raw.agents === undefined ? null : (Array.isArray(raw.agents) ? raw.agents : fail('agents must be a list.')).map(parseAgent), repos: Object.entries(map(raw.repos, 'repos')).map(([name, entry]) => parseRepo(name, entry)), commands: Object.entries(map(raw.commands, 'commands')).map(([name, entry]) => parseCommand(name, entry)),
		servers, live_tests: texts(raw.live_tests, 'live_tests').map(host => host.toLowerCase()), sandbox: !['off', false].includes(raw.sandbox), budget_usd: raw.budget_usd === undefined ? 5 : number(raw.budget_usd, 0, 1000, 'budget_usd'), terminal: raw.terminal ? text(raw.terminal, 'terminal') : null,
		open: raw.open === undefined ? false : flag(raw.open, 'open') };
}

// Another user of this computer must not be able to change what runs here.
export const guarded = (file, mask, advice) => { const stat = fs.statSync(file); if (stat.mode & mask || (process.getuid && stat.uid !== process.getuid() && stat.uid !== 0)) throw new CStateError(`${file} can be ${mask & 0o44 ? 'read' : 'changed'} by other users. Run: ${advice} ${file}`); };

export function load(env = process.env) {
	const at = places(env);
	if (!fs.existsSync(at.file)) throw new CStateError(`There is no runner file yet. Run: cstate runner init`);
	guarded(at.file, 0o022, 'chmod 600');
	return { ...parse(fs.readFileSync(at.file, 'utf8')), at };
}
export function connection(config, env = process.env) {
	let token = env.CSTATE_RUNNER_TOKEN;
	if (!token && fs.existsSync(config.at.token)) { guarded(config.at.token, 0o077, 'chmod 600'); token = fs.readFileSync(config.at.token, 'utf8').trim(); }
	if (!token) throw new CStateError('There is no runner token. Create a runner in cState (Security, Setup), then run: cstate runner init');
	if (!/^csr_[0-9a-f]{64}$/.test(token)) throw new CStateError('That is not a runner token. A runner token starts with csr_.');
	return resolveConfig({ url: config.url || env.CSTATE_URL, token }, {});
}

export const template = ({ url, agents, repo }) => `# cState runner. MonitorBot can only ask for what this file allows.
# Check it with: cstate runner check
url: ${JSON.stringify(url)}

# Agents on this computer. The first one is used when a rule says "any".
# With a local model nothing leaves this computer, for example:
#   - id: opencode
#     model: lmstudio/qwen3.5-27b
agents:
${agents.length ? agents.map(id => `  - ${id}`).join('\n') : '  # - opencode'}

# Repositories that this runner may change. It works in a fresh copy, never in your own folder.
#   patch  show the difference only
#   pr     open a pull request
#   push   commit to the branch, only after every check passed
# "open: true" lets an agent open in a window on this Mac, in "folder", after an admin approves it.
repos:
${repo || `  # api:
  #   url: git@github.com:acme/api.git
  #   deliver: [pr]
  #   setup: npm ci --ignore-scripts
  #   checks:
  #     test: npm test`}

# An agent may open in a window for a problem without a repository (a server, a host), after an admin approves it.
open: false

# Commands that MonitorBot may start by name. "undo" runs by itself after the time that the rule sets.
commands:
  # update-packages:
  #   title: Install security updates
  #   run: ssh {server} sudo unattended-upgrade
  #   params:
  #     server: [web-1]
  # close-site:
  #   phase: contain
  #   run: ssh {server} sudo /usr/local/bin/office-only on
  #   undo: ssh {server} sudo /usr/local/bin/office-only off
  #   params:
  #     server: [web-1]

# Servers that this runner looks at over SSH. The look is read-only.
servers:
  # web-1: { ssh: web-1, every: 15 }

# Hosts that a live test may touch. Only hosts that are yours.
live_tests: []

# The most that one agent job may cost, in US dollars, where the agent can count it.
budget_usd: 5
`;
