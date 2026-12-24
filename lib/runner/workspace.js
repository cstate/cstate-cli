// A fresh copy of one repository for one job. The git folder is outside the copy, so an agent cannot change it.
import fs from 'node:fs';
import path from 'node:path';
import { checkEnv, ownEnv, run, sandboxKind, tail, which, wrap } from './sandbox.js';

// A change to these can run code with the rights of your build system. It is shown, never sent.
const guardedPaths = [/^\.github\/(workflows|actions)\//, /^\.gitlab-ci\.yml$/, /^\.circleci\//, /^\.buildkite\//, /^azure-pipelines\.yml$/, /^bitbucket-pipelines\.yml$/, /^Jenkinsfile$/, /^\.gitattributes$/, /^\.gitmodules$/, /^\.husky\//, /^(CLAUDE|AGENTS)\.md$/, /^\.(claude|cursor|codex|opencode|vscode)\//];
const testPaths = /(^|\/)(tests?|specs?|__tests__|e2e|cypress)\/|(^|\/)(tests?|specs?)\.[a-z]+$|(^|\/)test_[^/]+\.py$|[._-](test|spec)s?\.[a-z]+$|(Test|Tests|Spec)\.(php|java|kt|cs|swift)$|(^|\/)(phpunit|jest|vitest|playwright|pytest)[\w.]*$/i;
const secrets = [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, /\b(ghp|gho|ghs|ghr)_[A-Za-z0-9]{36}\b/, /\bgithub_pat_[A-Za-z0-9_]{60,}\b/, /\bAKIA[0-9A-Z]{16}\b/, /\bsk-(ant|proj|or)-[A-Za-z0-9_-]{20,}/, /\bxox[abpr]-[A-Za-z0-9-]{20,}/, /\b(sk|rk)_live_[A-Za-z0-9]{20,}/, /\bcs[rs]_[0-9a-f]{64}\b/];
const glob = pattern => new RegExp('^' + pattern.split('**').map(part => part.split('*').map(text => text.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('[^/]*')).join('.*') + '$');

export class Workspace {
	constructor({ id, repo, at, signal, sandbox = true }) {
		this.repo = repo; this.signal = signal; this.sandbox = sandbox;
		this.root = path.join(at.work, id); this.tree = path.join(this.root, 'tree'); this.gitDir = path.join(this.root, 'git');
		this.dirs = { home: path.join(this.root, 'home'), tmp: path.join(this.root, 'tmp'), packages: at.packages };
		fs.rmSync(this.root, { recursive: true, force: true });
		for (const folder of [this.root, this.dirs.home, this.dirs.tmp, this.dirs.packages]) fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
	}
	async raw(args, { cwd = this.root, minutes = 10, quiet = false } = {}) {
		const result = await run(['git', '-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', '-c', 'commit.gpgsign=false', '-c', 'advice.detachedHead=false', ...args], { cwd, minutes, signal: this.signal, env: ownEnv({ GIT_TERMINAL_PROMPT: '0', GIT_CONFIG_COUNT: '0', LC_ALL: 'C' }), keep: 4000000 });
		if (!result.ok && !quiet) throw Object.assign(new Error(result.ended === 'stopped' ? 'Stopped.' : `git ${args.find(arg => !arg.startsWith('-')) || ''} failed: ${tail(result.err, 300) || result.error || result.ended}`), { stopped: result.ended === 'stopped' });
		return result;
	}
	git(args, options) { return this.raw(['--git-dir', this.gitDir, '--work-tree', this.tree, ...args], { cwd: this.tree, ...options }); }
	async clone(branch) {
		this.branch = branch;
		await this.raw(['clone', '--quiet', '--no-tags', '--single-branch', '--branch', branch, '--depth', '50', '--separate-git-dir', this.gitDir, '--', this.repo.url, this.tree]);
		this.config = fs.readFileSync(path.join(this.gitDir, 'config'), 'utf8');
		this.base = (await this.git(['rev-parse', 'HEAD'])).out.trim();
	}
	exists(file) { return fs.existsSync(path.join(this.tree, file)); }

	// A setup or a check from the runner file. It runs in the sandbox, with a home folder of its own.
	async shell(command, { network = 'local', minutes = this.repo.minutes, packages = false, cwd = this.tree } = {}) {
		const argv = ['/bin/sh', '-c', command];
		return run(this.sandbox && sandboxKind() ? wrap(argv, { write: [this.root === cwd ? this.root : cwd, this.dirs.home, this.dirs.tmp, ...(packages ? [this.dirs.packages] : [])], read: [this.gitDir, this.dirs.packages, ...this.repo.read], network }) : argv, { cwd, minutes, signal: this.signal, env: checkEnv(this.repo.env, this.dirs) });
	}
	async setup() {
		if (!this.repo.setup) return null;
		const result = await this.shell(this.repo.setup, { network: 'all', packages: true });
		if (!result.ok) return result;
		// What the setup made is not part of the change.
		await this.git(['checkout', '--quiet', '--', '.'], { quiet: true });
		const made = (await this.git(['ls-files', '--others', '--exclude-standard', '--directory', '-z'])).out.split('\0').filter(Boolean);
		if (made.length) fs.appendFileSync(path.join(this.gitDir, 'info', 'exclude'), '\n' + made.map(file => '/' + file.replace(/([*?[\]\\ !#])/g, '\\$1')).join('\n') + '\n');
		return result;
	}
	async check({ name, run: command }) {
		const result = await this.shell(command, { network: this.repo.network ? 'all' : 'local' });
		return { name, ok: result.ok, ms: result.ms, stopped: result.ended === 'stopped', tail: tail((result.ended === 'timeout' ? `Did not finish in ${this.repo.minutes} minutes.\n` : '') + result.all) || result.error || '' };
	}
	// Did this check fail before the change as well?
	async failedBefore(check) {
		const before = path.join(this.root, 'before');
		await this.raw(['clone', '--quiet', '--no-hardlinks', '--no-checkout', this.gitDir, before], { quiet: true });
		if (!(await this.raw(['checkout', '--quiet', this.base], { cwd: before, quiet: true })).ok) return null;
		if (this.repo.setup && !(await this.shell(this.repo.setup, { network: 'all', packages: true, cwd: before })).ok) return null;
		return !(await this.shell(check.run, { network: this.repo.network ? 'all' : 'local', cwd: before })).ok;
	}

	// The commit as a file that git can apply again, pictures included.
	// Git writes the file itself: as text here, a file that is not UTF-8 would change on the way.
	async patch() { const file = path.join(this.root, 'change.patch'); await this.git(['diff', '--binary', '--full-index', '--src-prefix=a/', '--dst-prefix=b/', '--no-color', '--no-ext-diff', '--no-textconv', '--no-renames', `--output=${file}`, this.base, 'HEAD']); return fs.readFileSync(file); }
	async apply(file) {
		const result = await this.git(['apply', '--3way', '--whitespace=nowarn', file], { quiet: true });
		if (!result.ok) throw new Error(`Somebody changed the same lines on ${this.branch} in the meantime. Let the agent look again.`);
	}
	// Back to the last commit, for the next agent. What the setup made stays.
	async clean() { await this.git(['reset', '--quiet', '--hard', 'HEAD']); await this.git(['clean', '--quiet', '-fd']); }
	// The person of this computer, or the runner where git knows nobody, as on most servers.
	async who() {
		const read = async (key, other) => (await this.raw(['config', '--global', '--get', key], { quiet: true })).out.trim() || other;
		return ['-c', `user.name=${await read('user.name', 'cState Runner')}`, '-c', `user.email=${await read('user.email', 'runner@localhost')}`];
	}
	// Takes what changed as one commit on top of the start. Checks run after this, so their files never get in.
	async commit(message) {
		fs.writeFileSync(path.join(this.gitDir, 'config'), this.config);
		await this.git(['reset', '--quiet', '--soft', this.base]); await this.git(['add', '--all']);
		const names = (await this.git(['diff', '--cached', '--name-only', '--no-renames', '-z'])).out.split('\0').filter(Boolean);
		if (!names.length) return { files: [], diff: '' };
		const diff = (await this.git(['diff', '--cached', '--src-prefix=a/', '--dst-prefix=b/', '--no-color', '--no-ext-diff', '--no-textconv', '--no-renames'])).out;
		await this.git([...await this.who(), 'commit', '--quiet', '--no-verify', '-m', message]);
		this.head = (await this.git(['rev-parse', 'HEAD'])).out.trim();
		const own = this.repo.protect.map(glob);
		return { files: names, diff, commit: this.head, guarded: names.filter(name => guardedPaths.some(rule => rule.test(name)) || own.some(rule => rule.test(name))), tests: names.filter(name => testPaths.test(name)), secret: diff.split('\n').some(line => line.startsWith('+') && secrets.some(rule => rule.test(line))) };
	}
	// Returns false when somebody pushed in the meantime.
	async push(target = this.branch) {
		const result = await this.git(['push', '--quiet', 'origin', `HEAD:refs/heads/${target}`], { quiet: true });
		if (result.ok) return true;
		if (/non-fast-forward|fetch first|\[rejected\]|cannot lock ref/i.test(result.err)) return false;
		throw new Error(`git push failed: ${tail(result.err, 400)}`);
	}
	async follow() {
		await this.git(['fetch', '--quiet', 'origin', `+refs/heads/${this.branch}:refs/remotes/origin/${this.branch}`]);
		const moved = await this.git([...await this.who(), 'rebase', '--quiet', `origin/${this.branch}`], { quiet: true });
		if (!moved.ok) { await this.git(['rebase', '--abort'], { quiet: true }); throw new Error(`Somebody changed the same lines on ${this.branch}. Start this again.`); }
		this.base = (await this.git(['rev-parse', `origin/${this.branch}`])).out.trim(); this.head = (await this.git(['rev-parse', 'HEAD'])).out.trim();
	}
	async pullRequest({ title, body, branch }) {
		if (!await this.push(branch)) throw new Error(`The branch ${branch} exists already.`);
		const [host, ...rest] = this.repo.address.split('/'), slug = rest.join('/'), gh = which('gh');
		if (gh && host === 'github.com') {
			const file = path.join(this.dirs.tmp, 'body.md'); fs.writeFileSync(file, body);
			const made = await run([gh, 'pr', 'create', '--repo', slug, '--base', this.branch, '--head', branch, '--title', title, '--body-file', file], { cwd: this.root, minutes: 2, signal: this.signal }), url = made.out.match(/https:\/\/\S+/)?.[0];
			if (made.ok && url) return { url, open: true };
		}
		return { url: host === 'github.com' ? `https://github.com/${slug}/compare/${this.branch}...${branch}?expand=1` : /gitlab/.test(host) ? `https://${host}/${slug}/-/merge_requests/new?merge_request%5Bsource_branch%5D=${encodeURIComponent(branch)}` : null, open: false };
	}
	async revert(commit, message) {
		if (!(await this.git(['cat-file', '-e', `${commit}^{commit}`], { quiet: true })).ok) await this.git(['fetch', '--quiet', '--unshallow', 'origin'], { quiet: true });
		if (!(await this.git(['merge-base', '--is-ancestor', commit, 'HEAD'], { quiet: true })).ok) throw new Error(`The commit ${commit.slice(0, 9)} is not on ${this.branch}. There is nothing to undo.`);
		const result = await this.git([...await this.who(), 'revert', '--no-commit', commit], { quiet: true });
		if (!result.ok) { await this.git(['revert', '--abort'], { quiet: true }); throw new Error('Later commits changed the same lines, so the undo needs a person.'); }
		return this.commit(`${message}\n\nThis reverts commit ${commit}.`);
	}
	remove() { fs.rmSync(this.root, { recursive: true, force: true }); }
}
