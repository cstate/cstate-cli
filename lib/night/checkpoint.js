// Checkpoints of a folder in Git. They are commits outside of every branch, so the branch, the index and the files stay as they are.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

export function git(folder, args, { env = {}, input, ok = false } = {}) {
	const answer = spawnSync('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', '-c', 'commit.gpgsign=false', ...args], { cwd: folder, encoding: 'utf8', input, env: { ...process.env, ...env }, maxBuffer: 256 * 1024 * 1024 });
	if (answer.status !== 0 && !ok) throw new Error(`Git: ${(answer.stderr || answer.error?.message || '').trim().split('\n').at(-1)}`);
	return ok ? answer : answer.stdout.trim();
}
export const top = folder => { const answer = git(folder, ['rev-parse', '--show-toplevel'], { ok: true }); return answer.status === 0 ? answer.stdout.trim() : null; };

/** Keeps every file that Git does not ignore, also new ones. */
export function keep(folder, id, number) {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cstate-')), env = { GIT_INDEX_FILE: path.join(dir, 'index'), GIT_AUTHOR_NAME: 'cState', GIT_AUTHOR_EMAIL: 'night@cstate.invalid', GIT_COMMITTER_NAME: 'cState', GIT_COMMITTER_EMAIL: 'night@cstate.invalid' };
	try {
		const head = git(folder, ['rev-parse', '--verify', '-q', 'HEAD'], { ok: true }).stdout.trim();
		if (head) git(folder, ['read-tree', head], { env });
		git(folder, ['add', '-A', '--', ':/'], { env });
		const commit = git(folder, ['commit-tree', git(folder, ['write-tree'], { env }), ...(head ? ['-p', head] : []), '-m', `cState checkpoint ${number}`], { env });
		git(folder, ['update-ref', `refs/cstate/night/${id}/${number}`, commit]);
		return commit;
	} finally { fs.rmSync(dir, { recursive: true, force: true }); }
}
/** The folders with the settings of Git, also those of a linked work tree. */
export const gitFolders = folder => [...new Set(['--absolute-git-dir', '--git-common-dir'].map(name => git(folder, ['rev-parse', '--path-format=absolute', name], { ok: true })).filter(answer => answer.status === 0).map(answer => answer.stdout.trim()))];
const parts = text => text.split('\0').filter(Boolean);
export const changed = (folder, from, to) => parts(git(folder, ['diff', '--name-only', '--no-renames', '-z', from, to]));
/** Brings the files back to a checkpoint. The branch and the index do not move. */
export function back(folder, from, to) {
	const root = top(folder) || folder, rows = parts(git(root, ['diff', '--name-status', '--no-renames', '-z', from, to])), write = [], gone = [];
	for (let i = 0; i < rows.length; i += 2) (rows[i] === 'D' ? gone : write).push(rows[i + 1]);
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cstate-')), env = { GIT_INDEX_FILE: path.join(dir, 'index') };
	const remove = name => {
		fs.rmSync(path.join(root, name), { force: true });
		for (let up = path.dirname(name); up !== '.'; up = path.dirname(up)) try { fs.rmdirSync(path.join(root, up)); } catch { break; }
	};
	try {
		git(root, ['read-tree', to], { env });
		if (write.length) git(root, ['checkout-index', '-f', '-z', '--stdin'], { env, input: write.join('\0') + '\0' });
		// The ignore rules are the old ones first. A file that they cover belongs to the person and was never part of the work.
		const rules = name => path.basename(name) === '.gitignore', rest = gone.filter(name => !rules(name));
		gone.filter(rules).forEach(remove);
		const own = new Set(rest.length ? parts(git(root, ['check-ignore', '--no-index', '-z', '--stdin'], { env, ok: true, input: rest.join('\0') + '\0' }).stdout) : []);
		rest.filter(name => !own.has(name)).forEach(remove);
	} finally { fs.rmSync(dir, { recursive: true, force: true }); }
}
