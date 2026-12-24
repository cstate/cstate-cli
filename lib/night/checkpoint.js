// Checkpoints of a folder in Git. They are commits outside of every branch, so the branch, the index and the files stay as they are.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

export function git(folder, args, { env = {}, input, ok = false } = {}) {
	const answer = spawnSync('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgsign=false', ...args], { cwd: folder, encoding: 'utf8', input, env: { ...process.env, ...env }, maxBuffer: 256 * 1024 * 1024 });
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
export const changed = (folder, from, to) => git(folder, ['diff', '--name-only', from, to]).split('\n').filter(Boolean);
/** Brings the files back to a checkpoint. The branch does not move. */
export function back(folder, from, to) {
	const answer = spawnSync('git', ['diff', '--binary', '--full-index', from, to], { cwd: folder, maxBuffer: 256 * 1024 * 1024 });
	if (answer.status !== 0) throw new Error('Git could not compare the checkpoints.');
	if (answer.stdout.length) git(top(folder) || folder, ['apply', '--whitespace=nowarn', '-'], { input: answer.stdout });
}
