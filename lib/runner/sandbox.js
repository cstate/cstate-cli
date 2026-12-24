// Runs programs with a small environment, inside the sandbox of the operating system.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';

export function which(name, env = process.env) {
	if (name.includes('/')) return fs.existsSync(name) ? name : null;
	for (const folder of (env.PATH || '').split(path.delimiter)) { if (!folder) continue; const file = path.join(folder, name); try { fs.accessSync(file, fs.constants.X_OK); if (fs.statSync(file).isFile()) return file; } catch { /* next */ } }
	return null;
}
let found;
export function sandboxKind() {
	if (found !== undefined) return found;
	if (process.platform === 'darwin') found = fs.existsSync('/usr/bin/sandbox-exec') ? 'sandbox-exec' : null;
	else { const bwrap = which('bwrap'); found = bwrap && spawnSync(bwrap, ['--ro-bind', '/', '/', '--unshare-net', 'true'], { timeout: 5000 }).status === 0 ? 'bwrap' : null; }
	return found;
}

export const sandboxHelp = () => process.platform !== 'linux' ? 'This computer has no sandbox.' : which('bwrap') ? 'bubblewrap cannot start here. Ubuntu blocks it by default. As root, load the one profile that allows it:\n  cd "$(mktemp -d)" && apt-get download apparmor-profiles && dpkg -x apparmor-profiles_*.deb .\n  cp usr/share/apparmor/extra-profiles/bwrap-userns-restrict /etc/apparmor.d/ && apparmor_parser -r /etc/apparmor.d/bwrap-userns-restrict' : 'This computer has no sandbox. Install bubblewrap (apt install bubblewrap).';

// Folders under the home folder that hold tools. Everything else there stays unreadable for checks and agents.
const toolFolders = ['.local/bin', '.local/lib', '.local/share/mise', '.local/share/uv', '.local/share/pnpm', '.local/share/claude', '.nvm', '.volta', '.asdf', '.fnm', '.rbenv', '.pyenv', '.rustup', '.cargo/bin', '.cargo/registry', '.bun', '.deno', '.opencode', '.composer/vendor', 'go/bin', 'go/pkg', 'Library/pnpm', '.gitconfig', '.config/git'];
const quote = value => JSON.stringify(value);
const real = value => { try { return fs.realpathSync(value); } catch { try { return path.join(fs.realpathSync(path.dirname(value)), path.basename(value)); } catch { return value; } } };

// Tools that live in other folders under the home folder: what PATH names, and the place that a tool really comes from.
let tools;
function pathFolders(home) {
	if (tools) return tools; const out = new Set(), inside = folder => folder.startsWith(home + path.sep);
	for (const folder of (process.env.PATH || '').split(path.delimiter).filter(Boolean).map(real)) if (inside(folder)) out.add(folder);
	for (const name of ['node', 'npm', 'npx', 'pnpm', 'yarn', 'corepack', 'bun', 'deno', 'php', 'composer', 'python3', 'pip3', 'uv', 'poetry', 'ruby', 'bundle', 'go', 'cargo', 'rustc', 'java', 'mvn', 'gradle', 'dotnet', 'make']) {
		const file = which(name), target = file && real(file), prefix = target?.match(/^(.+?)\/(?:lib\/node_modules|libexec|bin)\//)?.[1]; if (prefix && inside(prefix)) out.add(prefix); else if (target && inside(target)) out.add(path.dirname(target));
	}
	return tools = [...out];
}

// write: folders the program may change. locked: folders inside them that it may only read. read: folders under the home folder it may read. network: 'all' or 'local'.
export function wrap(argv, { write = [], read = [], locked = [], network = 'local', keychain = false, kind = sandboxKind() } = {}) {
	const home = real(os.homedir()), writable = [...new Set(write.map(real))], readable = [...new Set([...toolFolders.map(folder => path.join(home, folder)), ...pathFolders(home), ...read.map(real), ...writable])];
	if (kind === 'sandbox-exec') {
		const paths = list => list.map(item => `(subpath ${quote(item)})`).join(' ');
		const profile = ['(version 1)', '(allow default)', `(deny file-read-data (subpath ${quote(home)}))`, `(allow file-read-data (literal ${quote(home)}) ${paths(readable)})`, '(deny file-write*)', `(allow file-write* ${paths(writable)} (literal "/dev/null") (literal "/dev/zero") (literal "/dev/tty") (literal "/dev/stdout") (literal "/dev/stderr") (literal "/dev/dtracehelper") (regex #"^/dev/fd/"))`, ...(locked.length ? [`(deny file-write* ${paths(locked.map(real))})`] : []),
			// An agent needs the internet, and no socket of another program such as Docker. macOS looks up names through mDNSResponder.
			...(network === 'all' ? ['(deny network-outbound (remote unix-socket))', `(allow network-outbound (remote unix-socket (path-literal "/private/var/run/mDNSResponder")) ${[...writable, ...read.map(real)].map(item => `(remote unix-socket (subpath ${quote(item)}))`).join(' ')})`] : ['(deny network*)', '(allow network-bind (local ip "localhost:*"))', '(allow network-inbound (local ip "localhost:*"))', '(allow network-outbound (remote ip "localhost:*"))', `(allow network-outbound ${writable.map(item => `(remote unix-socket (subpath ${quote(item)}))`).join(' ')})`, `(allow network-bind ${writable.map(item => `(local unix-socket (subpath ${quote(item)}))`).join(' ')})`]),
			'(deny appleevent-send)', `(deny process-exec (literal "/usr/bin/open") (literal "/usr/bin/osascript") (literal "/bin/launchctl")${keychain ? '' : ' (literal "/usr/bin/security")'})`].join('\n');
		return ['/usr/bin/sandbox-exec', '-p', profile, ...argv];
	}
	if (kind === 'bwrap') {
		// These folders start empty: they hold the files of other programs and the sockets of PostgreSQL, Docker and systemd. A socket works on a read-only disk and without a network.
		const hidden = [...new Set(['/run', '/tmp', '/var/tmp', home].filter(item => fs.existsSync(item)).map(real))], under = item => hidden.some(folder => item.startsWith(folder + path.sep));
		const there = [...readable, real('/etc/resolv.conf'), '/run/current-system'].filter(item => under(item) && fs.existsSync(item));
		return [which('bwrap'), '--die-with-parent', '--new-session', '--unshare-pid', '--unshare-ipc', '--cap-drop', 'ALL', '--ro-bind', '/', '/', '--dev', '/dev', '--proc', '/proc', ...hidden.flatMap(item => ['--tmpfs', item]), ...there.flatMap(item => ['--ro-bind', item, item]), ...writable.filter(item => fs.existsSync(item)).flatMap(item => ['--bind', item, item]), ...locked.map(real).filter(item => fs.existsSync(item)).flatMap(item => ['--ro-bind', item, item]), ...(network === 'all' ? [] : ['--unshare-net']), '--', ...argv];
	}
	return argv;
}

const base = ['PATH', 'LANG', 'LC_ALL', 'LC_CTYPE', 'TERM', 'SHELL', 'USER', 'LOGNAME', 'TZ', 'SSL_CERT_FILE', 'NODE_EXTRA_CA_CERTS'];
const pick = (names, env) => Object.fromEntries(names.filter(name => env[name] !== undefined && !/^CSTATE_/.test(name)).map(name => [name, env[name]]));
// For setup and checks: a home folder of their own, and only the variables that the runner file names.
export const checkEnv = (extra, { home, tmp, packages }, env = process.env) => ({ ...pick([...base, ...extra], env), HOME: home, TMPDIR: tmp, CI: '1', NO_COLOR: '1', npm_config_cache: path.join(packages, 'npm'), npm_config_update_notifier: 'false', COMPOSER_HOME: path.join(packages, 'composer'), COMPOSER_CACHE_DIR: path.join(packages, 'composer', 'cache'), PIP_CACHE_DIR: path.join(packages, 'pip'), UV_CACHE_DIR: path.join(packages, 'uv'), CARGO_HOME: path.join(packages, 'cargo'), GOMODCACHE: path.join(packages, 'go'), GOCACHE: path.join(packages, 'go-build'), YARN_CACHE_FOLDER: path.join(packages, 'yarn'), BUNDLE_USER_HOME: path.join(packages, 'bundle') });
export const agentEnv = (extra, { tmp }, env = process.env) => ({ ...pick([...base, 'HOME', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_STATE_HOME', 'XDG_CACHE_HOME', ...extra], env), TMPDIR: tmp, NO_COLOR: '1' });
// For git, ssh and your own commands: your environment, without the cState tokens.
export const ownEnv = (extra = {}, env = process.env) => ({ ...Object.fromEntries(Object.entries(env).filter(([name]) => !/^CSTATE_/.test(name))), ...extra });

// Runs one program. Its whole process group ends at the time limit or when the job is stopped. Nothing here goes through a shell.
export function run(argv, { cwd, env = ownEnv(), input, minutes = 10, signal, onData, keep = 400000 } = {}) {
	return new Promise(resolve => {
		const started = Date.now(); let out = '', err = '', all = '', ended = null, settled = false;
		const finish = (code, error) => { if (settled) return; settled = true; clearTimeout(timer); clearTimeout(hard); signal?.removeEventListener('abort', stop); resolve({ code, ok: code === 0 && !ended, out, err, all, ended, error, ms: Date.now() - started }); };
		let child, hard;
		const kill = how => { try { process.kill(-child.pid, how); } catch { try { child.kill(how); } catch { /* gone */ } } };
		const halt = why => { if (ended || settled) return; ended = why; kill('SIGTERM'); hard = setTimeout(() => { kill('SIGKILL'); setTimeout(() => finish(null), 2000).unref(); }, 5000); };
		const stop = () => halt('stopped'), timer = setTimeout(() => halt('timeout'), minutes * 60000);
		try { child = spawn(argv[0], argv.slice(1), { cwd, env, detached: true, stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'] }); } catch (error) { return finish(null, error.message); }
		// A letter can lie across two chunks.
		const read = { out: new StringDecoder('utf8'), err: new StringDecoder('utf8') };
		const add = (kind, chunk) => { const text = read[kind].write(chunk); if (kind === 'out') out = (out + text).slice(-keep * 4); else err = (err + text).slice(-keep); all = (all + text).slice(-keep); onData?.(text, kind); };
		child.stdout.on('data', chunk => add('out', chunk)); child.stderr.on('data', chunk => add('err', chunk));
		child.on('error', error => finish(null, error.message)); child.on('close', code => finish(code));
		// A child that a check leaves behind may keep the pipe open. The exit of the program itself is the end.
		child.on('exit', code => setTimeout(() => { if (!settled) { kill('SIGKILL'); finish(code); } }, 1500));
		if (input !== undefined) { child.stdin.on('error', () => {}); child.stdin.end(input); }
		if (signal?.aborted) stop(); else signal?.addEventListener('abort', stop, { once: true });
	});
}
export const tail = (text, max = 2000) => String(text || '').replace(/\u001b\[[0-9;?]*[A-Za-z]/g, '').trim().slice(-max);
