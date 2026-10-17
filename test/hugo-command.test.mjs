import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const repo = fileURLToPath(new URL('..', import.meta.url));
const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'cstate-cli-hugo-'));
const executable = path.join(cwd, 'hugo');
const argvFile = path.join(cwd, 'argv.json');
await fs.writeFile(executable, `#!${process.execPath}\nrequire('node:fs').writeFileSync(process.env.CSTATE_ARGV_FILE,JSON.stringify(process.argv.slice(2))); process.exit(Number(process.env.CSTATE_HUGO_EXIT||0));\n`, { mode: 0o755 });
const env = { ...process.env, PATH: `${cwd}${path.delimiter}${process.env.PATH}`, CSTATE_ARGV_FILE: argvFile };
function run(args, extra = {}) {
	return spawnSync(process.execPath, [path.join(repo, 'bin/cstate.js'), ...args], { cwd, env: { ...env, ...extra }, encoding: 'utf8' });
}
test.after(() => fs.rm(cwd, { recursive: true, force: true }));

test('real Commander and execa forward value flags, leading --, downstream --, and dev defaults', async () => {
	for (const [args, expected] of [
		[['build', '--baseURL', 'https://status.example/sub dir/', '--destination', 'output folder', '--minify'], ['--baseURL', 'https://status.example/sub dir/', '--destination', 'output folder', '--minify']],
		[['serve', '--bind', '127.0.0.1', '--port=1315', '--disableFastRender'], ['server', '--bind', '127.0.0.1', '--port=1315', '--disableFastRender']],
		[['build', '--', '--baseURL', 'https://status.example/'], ['--baseURL', 'https://status.example/']],
		[['serve', '--', '--port', '1316'], ['server', '--port', '1316']],
		[['build', '--minify', '--', 'literal operand'], ['--minify', '--', 'literal operand']],
		[['dev', '--port', '1317'], ['server', '--theme=cstate', '--themesDir=../..', '--port', '1317']],
	]) {
		const result = run(args);
		assert.equal(result.status, 0, result.stderr);
		assert.deepEqual(JSON.parse(await fs.readFile(argvFile, 'utf8')), expected);
	}
});

test('build, serve, and dev propagate Hugo nonzero process exits', () => {
	for (const command of ['build', 'serve', 'dev']) {
		const result = run([command, '--baseURL', 'https://status.example/'], { CSTATE_HUGO_EXIT: '23' });
		assert.equal(result.status, 23, `${command}: ${result.stderr}`);
		assert.match(result.stderr, /Error:/);
	}
});

test('a missing Hugo binary fails instead of reporting success', () => {
	const result = run(['build'], { PATH: cwd + '/missing' });
	assert.equal(result.status, 1);
	assert.match(result.stderr, /hugo|ENOENT/);
});
