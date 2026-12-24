// "How it runs": one file for each project, so any agent or person can take over. cState writes the facts that it can read.
// It reads names of logins and never their values, and it never opens an .env file.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

export const file = 'docs/how-it-runs.md';
const START = '<!-- cState writes this part. Your own notes go below it. -->', END = '<!-- cState: end -->';
const read = (folder, name) => { try { return fs.readFileSync(path.join(folder, name), 'utf8').slice(0, 400_000); } catch { return ''; } };
const json = text => { try { return JSON.parse(text); } catch { return null; } };
const git = (folder, ...args) => { const answer = spawnSync('git', args, { cwd: folder, encoding: 'utf8', timeout: 20_000, maxBuffer: 32 * 1024 * 1024 }); return answer.status === 0 ? answer.stdout.trim() : ''; };
const code = text => `\`${String(text).replaceAll('`', '')}\``;

export function facts(folder, monitors = []) {
	const files = git(folder, 'ls-files').split('\n').filter(Boolean), has = name => files.includes(name), found = pattern => files.filter(name => pattern.test(name));
	const pack = json(read(folder, 'package.json')), composer = json(read(folder, 'composer.json'));
	const parts = [];
	for (const [name, text] of [['package.json', 'Node.js'], ['composer.json', 'PHP'], ['Cargo.toml', 'Rust'], ['go.mod', 'Go'], ['requirements.txt', 'Python'], ['pyproject.toml', 'Python'], ['Gemfile', 'Ruby'], ['Package.swift', 'Swift'], ['project.yml', 'Xcode project (xcodegen)']]) if (has(name) && !parts.includes(text)) parts.push(text);
	const packages = { ...pack?.dependencies, ...pack?.devDependencies, ...composer?.require };
	for (const [name, text] of [['astro', 'Astro'], ['next', 'Next.js'], ['nuxt', 'Nuxt'], ['@sveltejs/kit', 'SvelteKit'], ['vite', 'Vite'], ['express', 'Express'], ['laravel/framework', 'Laravel'], ['symfony/framework-bundle', 'Symfony'], ['expo', 'Expo']]) if (packages[name]) parts.push(text);
	const commands = [...Object.keys(pack?.scripts || {}).map(name => [`npm run ${name}`, pack.scripts[name]]), ...Object.keys(composer?.scripts || {}).filter(name => !name.startsWith('post-') && !name.startsWith('pre-')).map(name => [`composer ${name}`, [composer.scripts[name]].flat().join(' && ')]),
		...[...read(folder, 'Makefile').matchAll(/^([a-zA-Z][\w-]*):(?!=)/gm)].map(match => [`make ${match[1]}`, ''])];
	const deploy = [], jobs = [];
	for (const [pattern, text] of [[/^wrangler\.(toml|jsonc?)$/, 'Cloudflare Workers or Pages'], [/^fly\.toml$/, 'Fly.io'], [/^vercel\.json$/, 'Vercel'], [/^netlify\.toml$/, 'Netlify'], [/^render\.yaml$/, 'Render'], [/^Procfile$/, 'Processes in Procfile'], [/^(docker-)?compose\.ya?ml$/, 'Docker Compose'], [/^Dockerfile$/, 'Docker image']]) for (const name of found(pattern)) deploy.push(`${text}: ${code(name)}`);
	for (const name of found(/^(scripts\/|bin\/)?[\w-]*(deploy|release|publish|install)[\w-]*\.(sh|mjs|js|py|php)$/)) deploy.push(`Script: ${code(name)}`);
	for (const name of found(/^\.github\/workflows\/.+\.ya?ml$/)) {
		const text = read(folder, name), title = text.match(/^name:\s*(.+)$/m)?.[1]?.replace(/['"]/g, '') || path.basename(name), crons = [...text.matchAll(/cron:\s*['"]([^'"]+)['"]/g)].map(match => match[1]);
		if (crons.length) jobs.push(`${title}: ${crons.map(code).join(', ')} in UTC, in ${code(name)}`);
		if (/deploy|release|publish|wrangler|rsync|ssh /i.test(text)) deploy.push(`GitHub Actions "${title}": ${code(name)}`);
	}
	for (const match of read(folder, 'wrangler.toml').matchAll(/crons\s*=\s*\[([^\]]+)\]/g)) jobs.push(`Cloudflare: ${match[1].trim()}`);
	for (const name of ['routes/console.php', 'app/Console/Kernel.php']) for (const match of read(folder, name).matchAll(/(?:Schedule::|\$schedule->)(command|job|call)\(\s*(?:new\s+)?['"]?([\w:\\. -]+)[^;]*?->([a-zA-Z]\w*)\(([^)]*)\)/g)) if (!/^(fn|function)\b/.test(match[2])) jobs.push(`${match[2].trim()}: ${match[3]}${match[4] ? ` ${match[4].replace(/['"]/g, '')}` : ''}, in ${code(name)}`);
	for (const name of found(/(^|\/)crontab(\.\w+)?$/)) for (const line of read(folder, name).split('\n')) if (/^[\d*@]/.test(line.trim())) jobs.push(code(line.trim().replace(/(token|key|secret|password)=\S+/gi, '$1=…')));
	for (const name of ['README.md', 'docs/deploy.md', 'DEPLOY.md', 'CLAUDE.md']) for (const match of read(folder, name).matchAll(/^#{1,4}\s+(.*\b(?:deploy|release|roll ?back|publish)\w*\b.*)$/gim)) deploy.push(`Written in ${code(name)}: "${match[1].trim()}"`);
	const names = new Set();
	for (const name of found(/(^|\/)\.env\.(example|sample|dist|template)$/)) for (const match of read(folder, name).matchAll(/^\s*(?:export\s+)?([A-Z][A-Z0-9_]{2,})\s*=/gm)) names.add(match[1]);
	const used = git(folder, 'grep', '-hoE', "(process\\.env\\.|import\\.meta\\.env\\.|env\\(['\"]|getenv\\(['\"]|environ(\\.get\\(|\\[)['\"]|env::var\\(\")[A-Z][A-Z0-9_]{2,}", '--', ':!vendor', ':!node_modules', ':!*.min.js', ':!config/*.php');
	for (const line of used.split('\n')) { const name = line.match(/([A-Z][A-Z0-9_]{2,})$/)?.[1]; if (name) names.add(name); }
	const logins = [...names].filter(name => /KEY|TOKEN|SECRET|PASS|DSN|CREDENTIAL|WEBHOOK|DATABASE_URL|AUTH/.test(name)).sort();
	const remote = git(folder, 'remote', 'get-url', 'origin').replace(/\/\/[^@/]+@/, '//'), branch = git(folder, 'branch', '--show-current'), tag = git(folder, 'describe', '--tags', '--abbrev=0');
	return { name: pack?.name || composer?.name || path.basename(folder), parts, commands, deploy, jobs, logins, settings: names.size - logins.length, remote, branch, tag, monitors };
}
export function text(found) {
	const section = (title, list, none) => [`## ${title}`, '', ...(list.length ? list.map(item => `- ${item}`) : [none]), ''];
	return [START, '', `# How ${found.name} runs`, '', `Made with: ${found.parts.join(', ') || 'not known'}.`, '',
		...section('Where the code is', [found.remote && `Repository: ${found.remote}`, found.branch && `Branch: ${code(found.branch)}`, found.tag && `Last tag: ${code(found.tag)}`].filter(Boolean), 'This folder has no remote repository. The only copy is on this computer.'),
		...section('Commands', found.commands.slice(0, 30).map(([name, what]) => `${code(name)}${what ? `: ${code(what.slice(0, 160))}` : ''}`), 'cState found no commands.'),
		...section('How it goes live', found.deploy, 'cState found no deploy. Write it in your own notes below.'),
		...section('How to go back', [found.tag && `The last tag is ${code(found.tag)}.`].filter(Boolean), 'Not known. Write it in your own notes below, before you need it.'),
		...section('Jobs', found.jobs, 'cState found no planned jobs in the code.'),
		...section('Checks', found.monitors.map(item => `${item.name}: ${item.target || item.type}`), 'cState watches nothing of this project.'),
		...section('Logins that it needs (names only)', found.logins.map(code), 'cState found none.'), END].join('\n');
}
/** Writes the part of cState. The person's own notes stay. */
export function write(folder, made) {
	const target = path.join(folder, file), old = read(folder, file), from = old.indexOf(START), to = old.indexOf(END);
	const rest = from >= 0 && to > from ? [old.slice(0, from), old.slice(to + END.length)] : ['', old ? `\n\n${old}` : '\n\n## Your own notes\n\nServers, people, and what to do when it breaks.\n'];
	fs.mkdirSync(path.dirname(target), { recursive: true }); fs.writeFileSync(target, rest[0] + made + rest[1]); return target;
}
/** The monitors that belong to a folder: the same project name, or an address that the code names. */
export function monitorsOf(folder, list) {
	const name = path.basename(folder).toLowerCase();
	return list.filter(item => { if (item.project && item.project.toLowerCase() === name) return true; let host = ''; try { host = new URL(item.target).hostname; } catch { /* A job has no address. */ } return host && spawnSync('git', ['grep', '-qF', '--', host], { cwd: folder }).status === 0; });
}
