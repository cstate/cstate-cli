import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import chalk from 'chalk';
import { CStateError, createClient, resolveConfig } from '../agent/client.js';
import { connection, load, parse, places, template } from '../health/config.js';
import { Health } from '../health/loop.js';
import { readPools } from '../health/php.js';
import { look } from '../health/read.js';
import { describe, judge } from '../health/rules.js';
import { installService, removeService } from '../health/service.js';

const paint = () => new chalk.Instance({ level: process.stdout.isTTY && !process.env.NO_COLOR ? 1 : 0 });
async function piped() { const chunks = []; for await (const chunk of process.stdin) chunks.push(chunk); return Buffer.concat(chunks).toString('utf8').trim(); }
const helpers = { node: 'node.mjs', rust: 'rust.rs' };

// The PHP pools that a Debian or Ubuntu server has.
export function findPools(root = '/etc/php') {
	const list = folder => { try { return fs.readdirSync(folder); } catch { return []; } }, pools = [];
	for (const version of list(root)) for (const file of list(path.join(root, version, 'fpm/pool.d')).filter(name => name.endsWith('.conf'))) {
		const at = path.join(root, version, 'fpm/pool.d', file); let found = []; try { found = readPools(at); } catch { /* not readable */ }
		for (const pool of found) pools.push({ name: pool.name, file: at, only: found.length === 1 });
	}
	// Two versions of PHP often both have a pool "www".
	return pools.filter((pool, index) => pools.findIndex(other => other.name === pool.name) === index);
}

async function init(options) {
	const at = places(), exists = fs.existsSync(at.file), key = options.keyStdin ? await piped() : process.env.CSTATE_ALERT_KEY;
	const url = options.url || process.env.CSTATE_URL || (exists ? parse(fs.readFileSync(at.file, 'utf8')).url : null) || 'https://cloud.cstate.app';
	resolveConfig({ url, token: key || 'none' }, {});
	fs.mkdirSync(at.home, { recursive: true, mode: 0o755 });
	if (!exists) fs.writeFileSync(at.file, template({ url, name: options.name || os.hostname(), pools: findPools() }), { mode: 0o644 });
	if (key) { fs.writeFileSync(at.key, key + '\n', { mode: 0o600 }); fs.chmodSync(at.key, 0o600); }
	console.log(`${exists ? 'Kept' : 'Wrote'} ${at.file}`);
	if (!key && !fs.existsSync(at.key)) console.log('There is no key yet, so alerts go only to the log. Make a key in cState (Account, Send alerts), then run: cstate health init --key-stdin');
	console.log('\n1. Open the file and name what runs here.\n2. cstate health check\n3. cstate health service install');
}

async function check(options) {
	const config = load(), link = connection(config), answers = await Promise.all(config.checks.map(async entry => ({ entry, now: await look(entry) }))), c = paint();
	const rows = answers.map(({ entry, now }) => ({ name: entry.name, type: entry.type, problems: judge(entry, now).filter(rule => rule.on).map(rule => rule.title), text: describe(entry, now), numbers: now }));
	if (rows.some(row => row.problems.length)) process.exitCode = 1;
	if (options.json) return console.log(JSON.stringify({ server: config.name, alerts: !!link, checks: rows }));
	for (const row of rows) console.log(`${row.problems.length ? c.red('wrong') : c.green('ok   ')} ${row.name}: ${row.text}${row.problems.length && row.numbers.ok ? `\n         ${row.problems.join('. ')}` : ''}`);
	if (!link) console.log('      No key: alerts go only to the log.');
	if (options.send) {
		if (!link) throw new CStateError('There is no key. Run: cstate health init --key-stdin');
		await createClient(link).request('POST', link.token.startsWith('csa_') ? '/api/v1/alerts' : '/v1/alerts', { title: `Test from ${config.name}`, message: 'cState health can send alerts from this server.', source: config.name });
		console.log('      The test alert is on its way.');
	}
}

async function start() {
	const config = load(), link = connection(config), control = new AbortController(), log = text => console.log(process.env.INVOCATION_ID ? text : `${new Date().toISOString().slice(0, 19).replace('T', ' ')}  ${text}`);
	for (const name of ['SIGINT', 'SIGTERM']) process.on(name, () => control.abort());
	log(`Looks at ${config.checks.map(entry => entry.name).join(', ')} every ${config.every} seconds.${link ? '' : ' No key: alerts go only to this log.'}`);
	await new Health(config, link, { log }).start(control.signal);
}

export function registerHealth(program) {
	const health = program.command('health').description('Watch PHP, Node, Rust and Laravel queues on this server and send an alert when one is slow or stuck');
	health.command('init').description('Write the health file with the PHP pools of this server, and keep the alert key').option('--url <url>', 'cState Cloud or your MonitorBot (default: https://cloud.cstate.app)').option('--name <name>', 'Name of this server in alerts').option('--key-stdin', 'Read the alert key from stdin').action(init);
	health.command('check').description('Look once and print the numbers; exit 1 when something is wrong').option('--json', 'Print JSON').option('--send', 'Also send a test alert').action(check);
	health.command('start').description('Look again and again and send alerts, until you stop it').action(start);
	health.command('helper').description('Print the small file that lets an app report its numbers').argument('<language>', 'node or rust').action(language => {
		if (!Object.hasOwn(helpers, language)) throw new CStateError('There is a helper for node and for rust.');
		process.stdout.write(fs.readFileSync(new URL(`../health/helpers/${helpers[language]}`, import.meta.url), 'utf8'));
	});
	const service = health.command('service').description('Keep it at work on a Linux server');
	service.command('install').description('Start it now and after every restart (as root)').action(() => { load(); const made = installService(); console.log(`cState health is at work.\nService: ${made.file}\nLog: ${made.log}`); });
	service.command('remove').description('Stop it and take it out').action(() => console.log(removeService() ? 'The service is gone.' : 'There was no service.'));
}
