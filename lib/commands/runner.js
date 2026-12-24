import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import readline from 'node:readline/promises';
import chalk from 'chalk';
import { CStateError, resolveConfig } from '../agent/client.js';
import { address, connection, known, load, parse, places, template } from '../runner/config.js';
import { detect } from '../runner/agents.js';
import { sandboxHelp, sandboxKind, which } from '../runner/sandbox.js';
import { createLink, lookAt, offer, Runner } from '../runner/loop.js';
import { perform } from '../runner/jobs.js';
import { installService, logFile, removeService, serviceState } from '../runner/service.js';

const paint = () => new chalk.Instance({ level: process.stdout.isTTY && !process.env.NO_COLOR ? 1 : 0 });
const quote = value => JSON.stringify(String(value));
async function piped() { const chunks = []; for await (const chunk of process.stdin) chunks.push(chunk); return Buffer.concat(chunks).toString('utf8').trim(); }
const git = (folder, ...args) => { const answer = spawnSync('git', ['-C', folder, ...args], { encoding: 'utf8' }); return answer.status === 0 ? answer.stdout.trim() : ''; };

// Reads a folder and proposes its entry for the runner file. The owner sees it before anything runs.
export function describeRepo(folder) {
	const root = git(path.resolve(folder), 'rev-parse', '--show-toplevel'); if (!root) throw new CStateError(`${folder} is not a git repository.`);
	const url = git(root, 'remote', 'get-url', 'origin'); if (!url) throw new CStateError(`${root} has no remote named origin.`);
	const has = file => fs.existsSync(path.join(root, file)), setup = [], checks = {};
	if (has('package.json')) {
		let scripts = {}; try { scripts = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).scripts || {}; } catch { /* no scripts */ }
		const manager = has('pnpm-lock.yaml') ? 'pnpm' : has('yarn.lock') ? 'yarn' : 'npm'; setup.push({ npm: 'npm ci --ignore-scripts', pnpm: 'pnpm install --frozen-lockfile --ignore-scripts', yarn: 'yarn install --immutable' }[manager]);
		for (const name of ['test', 'typecheck', 'lint', 'build']) if (scripts[name] && !/no test specified/.test(scripts[name])) checks[name] = `${manager} run ${name}`;
	}
	if (has('composer.json')) { setup.push('composer install --no-interaction --no-scripts'); if (has('artisan')) checks['test-php'] = 'php artisan test'; else if (has('phpunit.xml') || has('phpunit.xml.dist')) checks['test-php'] = 'vendor/bin/phpunit'; }
	if (has('Cargo.toml')) checks['test-rust'] = 'cargo test'; if (has('go.mod')) checks['test-go'] = 'go test ./...'; if (has('uv.lock')) { setup.push('uv sync'); checks['test-python'] = 'uv run pytest'; }
	return { name: address(url).split('/').at(-1).replace(/[^\w.-]/g, '-'), url, folder: root, setup: setup.join(' && '), checks };
}
const repoText = repo => [`  ${/^[\w.-]+$/.test(repo.name) && !/^\d/.test(repo.name) ? repo.name : quote(repo.name)}:`, `    url: ${quote(repo.url)}`, `    folder: ${quote(repo.folder)}`, '    deliver: [pr]', ...(repo.setup ? [`    setup: ${quote(repo.setup)}`] : []), ...(Object.keys(repo.checks).length ? ['    checks:', ...Object.entries(repo.checks).map(([name, run]) => `      ${name}: ${quote(run)}`)] : ['    # checks:', '    #   test: npm test'])].join('\n');

async function init(options) {
	const at = places(), c = paint(), exists = fs.existsSync(at.file); let url = options.url || process.env.CSTATE_URL, token = process.env.CSTATE_RUNNER_TOKEN;
	if (options.tokenStdin) token = await piped();
	else if (!token && process.stdin.isTTY) { const rl = readline.createInterface({ input: process.stdin, output: process.stderr }); try { if (!url && !exists) url = (await rl.question('Address of your MonitorBot: ')).trim(); token = (await rl.question('Runner token (cState, Security, Setup): ')).trim(); } finally { rl.close(); } }
	if (exists) url ||= parse(fs.readFileSync(at.file, 'utf8')).url;
	if (!token) throw new CStateError('Create a runner in cState (Security, Setup). Then give its token: cstate runner init --token-stdin, or set CSTATE_RUNNER_TOKEN.');
	if (!/^csr_[0-9a-f]{64}$/.test(token)) throw new CStateError('That is not a runner token. A runner token starts with csr_.');
	const link = resolveConfig({ url, token }, {}), agents = detect({ agents: null });
	fs.mkdirSync(at.home, { recursive: true, mode: 0o700 }); fs.writeFileSync(at.token, token + '\n', { mode: 0o600 }); fs.chmodSync(at.token, 0o600);
	if (!exists) { let repo = ''; try { repo = repoText(describeRepo('.')); } catch { /* not in a repository */ } fs.writeFileSync(at.file, template({ url: link.base, agents: agents.map(agent => agent.id), repo }), { mode: 0o600 }); }
	console.log(`${exists ? 'Kept' : 'Wrote'} ${at.file}\nAgents here: ${agents.map(agent => `${agent.name} ${agent.version || ''}`.trim()).join(', ') || 'none. Install opencode: https://opencode.ai'}`);
	console.log(`\n1. Open the file and set what this computer may do.\n2. ${c.bold('cstate runner check')}\n3. ${c.bold('cstate runner start')}, or ${c.bold('cstate runner service install')} to keep it at work.`);
}
function add(folder = '.') {
	const at = places(), repo = describeRepo(folder), source = fs.existsSync(at.file) ? fs.readFileSync(at.file, 'utf8') : null; if (!source) throw new CStateError('There is no runner file yet. Run: cstate runner init');
	if (parse(source).repos.some(entry => entry.address === address(repo.url))) throw new CStateError(`${repo.name} is in the runner file already.`);
	const text = repoText(repo), next = /^repos:[ \t]*(\{\})?[ \t]*(#.*)?$/m.test(source) ? source.replace(/^repos:.*$/m, () => `repos:\n${text}`) : `${source.trimEnd()}\n\nrepos:\n${text}\n`;
	parse(next); fs.writeFileSync(at.file, next, { mode: 0o600 }); console.log(`Added to ${at.file}:\n\n${text}\n\nIt opens pull requests. Change "deliver" to [pr, push] to let it commit after the checks pass.`);
}
// Looks at the server once over SSH, then writes it into the runner file. A runner at work reads the new file by itself.
export function withServer(source, name, ssh) {
	const line = `  ${/^\d+$/.test(name) ? quote(name) : name}: { ssh: ${quote(ssh)}, every: 15 }`;
	return /^servers:[ \t]*(\{\})?[ \t]*(#.*)?$/m.test(source) ? source.replace(/^servers:.*$/m, () => `servers:\n${line}`) : `${source.trimEnd()}\n\nservers:\n${line}\n`;
}
async function addServer(name, ssh = name) {
	const at = places(); if (!fs.existsSync(at.file)) throw new CStateError('There is no runner file yet. Run: cstate runner init');
	const source = fs.readFileSync(at.file, 'utf8'); if (parse(source).servers.some(entry => entry.name === name)) throw new CStateError(`${name} is in the runner file already.`);
	const next = withServer(source, name, ssh), server = parse(next).servers.find(entry => entry.name === name); if (!server) throw new CStateError('The "servers" part of the runner file has another form. Add the server there by hand.');
	const text = await lookAt(server); fs.writeFileSync(at.file, next, { mode: 0o600 });
	console.log(`Added ${name} to ${at.file}. It has ${text.split('\n').filter(line => line.startsWith('pkg|')).length} packages. The runner looks at it every 15 minutes.`);
}
async function check(options) {
	const config = load(), agents = detect(config), c = paint(), good = text => console.log(`${c.green('ok')}    ${text}`), bad = text => { console.log(`${c.red('wrong')} ${text}`); process.exitCode = 1; }, info = text => console.log(`      ${text}`);
	good(config.at.file);
	if (!config.sandbox) info('The sandbox is off. Checks and agents can read your files.'); else if (sandboxKind()) good(`Sandbox: ${sandboxKind()}`); else bad(sandboxHelp());
	for (const agent of agents) good(`${agent.name} ${agent.version || ''}${agent.model ? `, ${agent.model}` : ''}${agent.local ? ', local model' : ''}`); if (!agents.length && config.agents?.length === 0) info('The file lists no agents. This runner does commands and updates.'); else if (!agents.length) bad(`No agent found. Install one of: ${known.join(', ')}.`);
	for (const wanted of config.agents || []) if (!agents.some(agent => agent.id === wanted.id)) bad(`${wanted.id} is in the file and not on this computer.`);
	for (const repo of config.repos) { const answer = spawnSync('git', ['ls-remote', '--heads', repo.url], { encoding: 'utf8', timeout: 20000, input: '', env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } }); (answer.status === 0 ? good : bad)(`${repo.name}: ${answer.status === 0 ? repo.deliver.join(', ') : 'git cannot read it'}${repo.checks.length ? `; checks ${repo.checks.map(entry => entry.name).join(', ')}` : '; no checks, so it never pushes'}`); }
	if (config.repos.some(repo => repo.deliver.includes('pr') && repo.address.startsWith('github.com/')) && !which('gh')) info('gh is not installed. The runner pushes a branch and gives you the link for the pull request.');
	for (const entry of config.commands) good(`Command ${entry.name}${entry.undo ? ', with an undo' : ''}`);
	if (options.servers !== false) await Promise.all(config.servers.map(async server => { try { const text = await lookAt(server); good(`Server ${server.name}: ${text.split('\n').filter(line => line.startsWith('pkg|')).length} packages`); } catch (error) { bad(`Server ${server.name}: ${error.message}`); } }));
	try { const answer = await createLink(connection(config))('POST', '/hello', offer(config, agents)); good(`MonitorBot knows this computer as ${answer.runner.name}${answer.paused ? ' (paused)' : ''}`); } catch (error) { bad(error.message); }
}
async function start() { const runner = new Runner(); let asked = false; for (const name of ['SIGINT', 'SIGTERM']) process.on(name, () => { if (asked) process.exit(1); asked = true; runner.say('Stopping'); runner.stop(); }); await runner.start(); }
function status(options = {}) {
	// For the Mac app: one JSON object, also when nothing is set up yet.
	if (options.json && !fs.existsSync(places().file)) return console.log(JSON.stringify({ configured: false, file: places().file, service: serviceState() }));
	const config = load(), agents = detect(config, process.env, { versions: !options.json }); let running = null; try { const pid = Number(fs.readFileSync(config.at.lock, 'utf8')); process.kill(pid, 0); running = pid; } catch { /* not at work */ }
	if (options.json) return console.log(JSON.stringify({ configured: true, file: config.at.file, log: logFile, url: config.url, running: running !== null, service: serviceState(), agents: agents.map(({ id, name, model }) => ({ id, name, model })), repos: config.repos.map(({ name, deliver }) => ({ name, deliver: deliver.at(-1) })), commands: config.commands.map(entry => entry.name), servers: config.servers.map(server => server.name) }));
	console.log(`Runner: ${running ? `at work (process ${running})` : 'not at work'}\nService: ${serviceState()}\nFile: ${config.at.file}\nAgents: ${agents.map(agent => agent.id).join(', ') || 'none'}\nRepositories: ${config.repos.map(repo => `${repo.name} (${repo.deliver.at(-1)})`).join(', ') || 'none'}\nCommands: ${config.commands.map(entry => entry.name).join(', ') || 'none'}\nServers: ${config.servers.map(server => server.name).join(', ') || 'none'}`);
	let held = []; try { held = JSON.parse(fs.readFileSync(config.at.state, 'utf8')).undos || []; } catch { /* none */ } for (const entry of held) console.log(`Ends ${entry.at.slice(0, 16).replace('T', ' ')} UTC: ${entry.title}`);
}
// Lets an agent do one task and shows the difference. Nothing leaves this computer except the words to the model.
async function attempt(name, words, options) {
	const config = load(), agents = detect(config), repo = config.repos.find(entry => entry.name === name); if (!repo) throw new CStateError(`The runner file has no repository ${name}. It has: ${config.repos.map(entry => entry.name).join(', ') || 'none'}.`);
	const branch = options.branch || spawnSync('git', ['ls-remote', '--symref', repo.url, 'HEAD'], { encoding: 'utf8', timeout: 20000, input: '' }).stdout?.match(/refs\/heads\/(\S+)/)?.[1] || 'main', control = new AbortController(); process.once('SIGINT', () => control.abort());
	const answer = await perform({ id: `try-${Date.now()}`, kind: 'agent', title: words.join(' ').slice(0, 100), message: 'Try', task: `${words.join(' ')}\n\nMake the smallest change. Do not commit.`, repo: { address: repo.address, branch, name: repo.name }, agent: options.agent || 'any', deliver: 'patch', minutes: 30 }, { config, agents, state: null, signal: control.signal, confirm: async () => false, log: () => {}, note: text => console.error(text) });
	if (answer.result.diff) console.log(answer.result.diff); console.error(`${answer.summary}${answer.result.agent ? ` (${answer.result.agent}${answer.result.cost_cents ? `, ${answer.result.cost_cents} cents` : ''})` : ''}`); for (const entry of answer.result.checks || []) console.error(`${entry.name}: ${entry.ok ? 'passed' : 'failed'}`); if (answer.state !== 'done') process.exitCode = 1;
}

export function registerRunner(program) {
	const runner = program.command('runner').description('Let MonitorBot start agents, updates and named commands on this computer, within a file that you control');
	runner.command('init').description('Write the runner file and keep the runner token of this computer').option('--url <url>', 'MonitorBot address (default: CSTATE_URL)').option('--token-stdin', 'Read the runner token from stdin').action(init);
	runner.command('add').description('Add a repository to the runner file, with the setup and the checks it finds').argument('[folder]', 'A folder of the repository', '.').action(add);
	runner.command('add-server').description('Look at a server over SSH and add it to the runner file').argument('<name>', 'What cState calls it').argument('[ssh]', 'A host of your SSH settings, or user@host').action(addServer);
	runner.command('check').description('Check the runner file, the sandbox, the agents, the repositories, the servers and the connection').option('--no-servers', 'Do not look at the servers').action(check);
	runner.command('start').description('Wait for work and do it, until you stop it').action(start);
	runner.command('status').description('Show if the runner is at work and what it may do').option('--json', 'Print one JSON object').action(status);
	runner.command('try').description('Let an agent do one task in a fresh copy and print the difference; nothing is sent').argument('<repo>', 'Name in the runner file').argument('<task...>', 'What to do').option('--agent <id>', 'Which agent').option('--branch <name>', 'Which branch').action(attempt);
	const service = runner.command('service').description('Keep the runner at work after a restart');
	service.command('install').description('Start it now and at every sign-in').action(() => { load(); const made = installService(); console.log(`The runner is at work.\nService: ${made.file}\nLog: ${made.log}${made.hint ? `\n${made.hint}` : ''}`); });
	service.command('remove').description('Stop it and take it out').action(() => console.log(removeService() ? 'The service is gone.' : 'There was no service.'));
}
