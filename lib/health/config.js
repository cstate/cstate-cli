// The health file names what runs on this server. cState only looks: it changes nothing.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import yaml from 'js-yaml';
import { CStateError, resolveConfig } from '../agent/client.js';
import { guarded } from '../runner/config.js';

export const kinds = ['php', 'node', 'rust', 'laravel'];
const limits = { php: ['busy'], node: ['busy', 'lag_ms', 'memory'], rust: ['busy', 'lag_ms'], laravel: ['wait_minutes'] };
export const defaults = { busy: 80, lag_ms: 200, memory: 90, wait_minutes: 10 };
const ranges = { busy: [1, 100], lag_ms: [10, 60000], memory: [1, 100], wait_minutes: [1, 1440] };

const fail = message => { throw new CStateError(`Health file: ${message}`); };

export function places(env = process.env) {
	const root = process.platform === 'linux' && process.getuid?.() === 0;
	const home = env.CSTATE_HEALTH_HOME || (root ? '/etc/cstate' : path.join(os.homedir(), '.config', 'cstate'));
	const state = env.CSTATE_HEALTH_HOME || !root ? home : '/var/lib/cstate-health';
	return { home, file: path.join(home, 'health.yml'), key: path.join(home, 'health.key'), state: path.join(state, 'health-state.json') };
}

function parseCheck(name, entry) {
	const where = `check ${name}`;
	if (!/^[a-z0-9][a-z0-9_.-]{0,60}$/i.test(name)) fail(`${where}: a name has letters, digits, dots and dashes.`);
	if (!entry || typeof entry !== 'object' || Array.isArray(entry)) fail(`${where} needs one of: ${kinds.join(', ')}.`);
	const kind = kinds.filter(item => item in entry);
	if (kind.length !== 1) fail(`${where} needs exactly one of: ${kinds.join(', ')}.`);
	const [type] = kind, at = entry[type], allowed = [type, ...limits[type], ...(type === 'php' ? ['pool'] : [])];
	for (const key of Object.keys(entry)) if (!allowed.includes(key)) fail(`${where} has an unknown setting "${key}". Known: ${allowed.join(', ')}.`);
	if (typeof at !== 'string' || !path.isAbsolute(at)) fail(`${where}: ${type} is a full path that starts with /.`);
	if (entry.pool !== undefined && typeof entry.pool !== 'string') fail(`${where}: pool is a name.`);
	const check = { name, type, at, ...(entry.pool ? { pool: entry.pool } : {}) };
	for (const key of limits[type]) {
		const value = entry[key] ?? defaults[key], [low, high] = ranges[key];
		if (typeof value !== 'number' || !(value >= low && value <= high)) fail(`${where}: ${key} must be a number from ${low} to ${high}.`);
		check[key] = value;
	}
	return check;
}

export function parse(source) {
	let raw;
	try { raw = yaml.load(source) ?? {}; } catch (error) { fail(`not valid YAML. ${error.reason || error.message}${error.mark ? ` (line ${error.mark.line + 1})` : ''}`); }
	if (typeof raw !== 'object' || Array.isArray(raw)) fail('it must have settings at the top.');
	for (const key of Object.keys(raw)) if (!['url', 'name', 'every', 'checks'].includes(key)) fail(`unknown setting "${key}". Known: url, name, every, checks.`);
	if (raw.url !== undefined && typeof raw.url !== 'string') fail('url must be a text.');
	if (raw.name !== undefined && (typeof raw.name !== 'string' || !raw.name.trim() || raw.name.length > 60)) fail('name must be a text of up to 60 characters.');
	const every = raw.every ?? 15;
	if (typeof every !== 'number' || !(every >= 5 && every <= 60)) fail('every must be a number of seconds from 5 to 60.');
	if (raw.checks !== undefined && raw.checks !== null && (typeof raw.checks !== 'object' || Array.isArray(raw.checks))) fail('checks must be a list of names with settings.');
	return { url: raw.url || null, name: raw.name?.trim() || os.hostname(), every, checks: Object.entries(raw.checks || {}).map(([name, entry]) => parseCheck(name, entry)) };
}

export function load(env = process.env) {
	const at = places(env);
	if (!fs.existsSync(at.file)) throw new CStateError('There is no health file yet. Run: cstate health init');
	guarded(at.file, 0o022, 'chmod 644');
	const config = { ...parse(fs.readFileSync(at.file, 'utf8')), at };
	if (!config.checks.length) throw new CStateError(`${at.file} has no checks yet. Add one under "checks".`);
	return config;
}

// No key is a normal state: the alerts then go only to the log.
export function connection(config, env = process.env) {
	let token = env.CSTATE_ALERT_KEY;
	if (!token && fs.existsSync(config.at.key)) { guarded(config.at.key, 0o077, 'chmod 600'); token = fs.readFileSync(config.at.key, 'utf8').trim(); }
	return token ? resolveConfig({ url: config.url || env.CSTATE_URL || 'https://cloud.cstate.app', token }, {}) : null;
}

export const template = ({ url, name, pools }) => `# cState health. cState looks at these programs and sends an alert when one is slow or stuck.
# Test it with: cstate health check
url: ${JSON.stringify(url)}
name: ${JSON.stringify(name)}   # stands in each alert
every: 15   # seconds

checks:
${pools.map(pool => `  ${pool.name}: { php: ${JSON.stringify(pool.file)}${pool.only ? '' : `, pool: ${JSON.stringify(pool.name)}`} }`).join('\n') || '  # shop: { php: /etc/php/8.4/fpm/pool.d/www.conf }'}
  # api: { node: /run/api-health }          # first: cstate health helper node
  # search: { rust: /run/search-health }    # first: cstate health helper rust
  # shop-jobs: { laravel: /srv/shop/storage/app/queue.json }
`;
