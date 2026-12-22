// Raises packages with the package manager of the project. No install script runs: only the lockfile and the manifest change.
import fs from 'node:fs';
import path from 'node:path';
import { tail } from './sandbox.js';

const name = /^(@?[\w.-]+\/)?[\w.-]+(\/[\w.-]+)*$/, version = /^[\w.+~-]{1,80}$/;
const json = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const managers = { 'package-lock.json': 'npm', 'npm-shrinkwrap.json': 'npm', 'pnpm-lock.yaml': 'pnpm', 'yarn.lock': 'yarn', 'composer.lock': 'composer', 'Cargo.lock': 'cargo', 'go.mod': 'go', 'go.sum': 'go', 'uv.lock': 'uv', 'poetry.lock': 'poetry', 'Gemfile.lock': 'bundler' };
const major = value => String(value).replace(/^v/, '').split('.')[0];

const npmVersions = (folder, item) => Object.entries(json(path.join(folder, 'package-lock.json')).packages || {}).filter(([place]) => place === `node_modules/${item.name}` || place.endsWith(`/node_modules/${item.name}`)).map(([, entry]) => entry.version);
const composerVersions = (folder, item) => { const lock = json(path.join(folder, 'composer.lock')); return [...lock.packages, ...(lock['packages-dev'] || [])].filter(entry => entry.name.toLowerCase() === item.name.toLowerCase()).map(entry => entry.version.replace(/^v/, '')); };

const recipes = {
	async npm({ folder, sh, item, file: lockfile }) {
		const lock = path.join(folder, lockfile), indent = text => text.match(/^([ \t]+)"/m)?.[1] || '  ', before = indent(fs.readFileSync(lock, 'utf8'));
		const flags = '--package-lock-only --ignore-scripts --no-audit --no-fund', manifest = json(path.join(folder, 'package.json')), section = ['dependencies', 'devDependencies', 'optionalDependencies'].find(key => manifest[key]?.[item.name]);
		if (section) { await sh(`npm install ${item.name}@${item.to} ${/^\d/.test(manifest[section][item.name]) ? '--save-exact ' : ''}${flags}`); }
		else {
			await sh(`npm update ${item.name} ${flags}`);
			// A parent asks for the old version. An override lifts only that version.
			if (npmVersions(folder, item).includes(item.from)) {
				const file = path.join(folder, 'package.json'), source = fs.readFileSync(file, 'utf8'), next = json(file); next.overrides = { ...next.overrides, [`${item.name}@${item.from}`]: item.to };
				fs.writeFileSync(file, JSON.stringify(next, null, source.match(/^([ \t]+)"/m)?.[1] || 2) + (source.endsWith('\n') ? '\n' : '')); await sh(`npm install ${flags}`);
			}
		}
		// npm takes the indent of package.json for the lockfile as well. The old one stays, so the difference shows only what changed.
		const after = fs.readFileSync(lock, 'utf8'); if (indent(after) !== before) fs.writeFileSync(lock, JSON.stringify(JSON.parse(after), null, before) + '\n');
		return !npmVersions(folder, item).includes(item.from);
	},
	async pnpm({ sh, item }) { await sh(`pnpm update ${item.name}@${item.to} --lockfile-only --ignore-scripts${item.direct ? '' : ' --depth Infinity'}`); },
	async yarn({ folder, sh, item }) { await sh(fs.existsSync(path.join(folder, '.yarnrc.yml')) ? `yarn ${item.direct ? 'up' : 'up --recursive'} ${item.name}${item.direct ? '@' + item.to : ''} --mode=update-lockfile` : `yarn upgrade ${item.name}@${item.to} --ignore-scripts --non-interactive`); },
	async composer({ folder, sh, item }) {
		const flags = '--no-install --no-scripts --no-plugins --no-interaction --ignore-platform-reqs', manifest = json(path.join(folder, 'composer.json')), dev = !!manifest['require-dev']?.[item.name], direct = dev || !!manifest.require?.[item.name];
		const first = await sh(`composer update ${item.name} --with ${item.name}:${item.to} --minimal-changes ${flags}`, true);
		if (!first.ok && direct) { await sh(`composer require ${dev ? '--dev ' : ''}"${item.name}:^${item.to}" --no-update --no-interaction --no-scripts --no-plugins`); await sh(`composer update ${item.name} --with-all-dependencies --minimal-changes ${flags}`); }
		else if (!first.ok) throw new Error(tail(first.all, 300));
		return !composerVersions(folder, item).includes(item.from.replace(/^v/, ''));
	},
	async cargo({ sh, item }) { await sh(`cargo update -p ${item.name}@${item.from} --precise ${item.to}`); },
	async go({ sh, item }) { await sh(`go get ${item.name}@v${item.to.replace(/^v/, '')} && go mod tidy`); },
	async uv({ sh, item }) { await sh(`uv lock --upgrade-package ${item.name}==${item.to}`); },
	async poetry({ sh, item }) { await sh(`poetry update ${item.name} --lock --no-interaction`); },
	async bundler({ sh, item }) { await sh(`bundle lock --update ${item.name} --conservative`); },
	async text({ folder, item, file }) {
		const place = path.join(folder, file), source = fs.readFileSync(place, 'utf8'), wanted = new RegExp(`^(${item.name.replace(/[-_.]+/g, '[-_.]+')}(?:\\[[^\\]]*\\])?\\s*==\\s*)${item.from.replace(/[.+]/g, '\\$&')}(?=\\s|;|$)`, 'gim'), next = source.replace(wanted, `$1${item.to}`);
		if (/--hash=/.test(source)) throw new Error('This file pins hashes.');
		if (next === source) throw new Error(`${item.name}==${item.from} is not in ${file}.`); fs.writeFileSync(place, next);
	},
};

// Returns the packages that could not be raised, each with the reason.
export async function raise(space, packages, note = () => {}) {
	const left = [];
	for (const item of packages) {
		const file = path.normalize(item.file || ''), kind = managers[path.basename(file)] || (/^requirements[\w.-]*\.txt$/.test(path.basename(file)) ? 'text' : null), folder = path.join(space.tree, path.dirname(file));
		note(`Updating ${item.name}`);
		try {
			if (!item.to) throw new Error('No fixed version is known.');
			if (!name.test(item.name) || !version.test(item.to) || !version.test(item.from || '0')) throw new Error('The name or the version has characters that a package manager does not use.');
			if (file.startsWith('..') || path.isAbsolute(file) || !kind) throw new Error(`No recipe for ${path.basename(file) || 'this file'}.`);
			// A link in the repository must not lead the runner to a file outside the copy.
			if (!(fs.realpathSync(path.join(space.tree, file)) + path.sep).startsWith(fs.realpathSync(space.tree) + path.sep)) throw new Error('The lockfile is outside the repository.');
			const sh = async (command, quiet) => { const result = await space.shell(command, { cwd: space.tree, network: 'all', packages: true, minutes: 8, ...(path.dirname(file) === '.' ? {} : { cwd: folder }) }); if (result.ended === 'stopped') throw Object.assign(new Error('Stopped.'), { stopped: true }); if (!result.ok && !quiet) throw new Error(tail(result.err || result.all, 300) || result.error); return result; };
			if (await recipes[kind]({ folder, sh, item, file: path.basename(file) }) === false) throw new Error(`Version ${item.from} is still in ${path.basename(file)}.`);
		} catch (error) { if (error.stopped) throw error; left.push({ ...item, why: error.message }); }
	}
	return left;
}
export const bigStep = packages => packages.some(item => item.to && item.from && major(item.from) !== major(item.to));
