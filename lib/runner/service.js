// Keeps the runner at work after a restart: a LaunchAgent on a Mac, a systemd user service on Linux.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { CStateError } from '../agent/client.js';

const label = 'app.cstate.runner', entry = fileURLToPath(new URL('../../bin/cstate.js', import.meta.url));
const mac = path.join(os.homedir(), 'Library', 'LaunchAgents', `${label}.plist`), linux = path.join(os.homedir(), '.config', 'systemd', 'user', 'cstate-runner.service');
export const logFile = path.join(os.homedir(), 'Library', 'Logs', 'cstate-runner.log');
const xml = value => String(value).replace(/[<>&]/g, char => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' })[char]), call = (...argv) => spawnSync(argv[0], argv.slice(1), { encoding: 'utf8', env: surroundings() });
// "su" and "sudo -u" leave out the address of the user's own systemd.
function surroundings() { const bus = process.platform === 'linux' && !process.env.XDG_RUNTIME_DIR && `/run/user/${process.getuid()}`; return bus && fs.existsSync(bus) ? { ...process.env, XDG_RUNTIME_DIR: bus } : process.env; }

// process.execPath names one version of Node, for example in the Cellar of Homebrew. The next upgrade removes it. The "node" of the PATH stays.
export function nodePath(env = process.env, exec = process.execPath) {
	for (const folder of (env.PATH || '').split(path.delimiter).filter(item => path.isAbsolute(item))) { const file = path.join(folder, 'node'); try { if (fs.realpathSync(file) === fs.realpathSync(exec)) return file; } catch { /* not here */ } }
	return exec;
}
// A runner with its own folder keeps that folder when it runs as a service.
const kept = env => ['CSTATE_RUNNER_HOME', 'CSTATE_RUNNER_CACHE'].filter(key => env[key]).map(key => [key, env[key]]);
export function plist(env = process.env) {
	return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key><string>${label}</string>
<key>ProgramArguments</key><array><string>${xml(nodePath(env))}</string><string>${xml(entry)}</string><string>runner</string><string>start</string></array>
<key>EnvironmentVariables</key><dict><key>PATH</key><string>${xml(env.PATH || '/usr/bin:/bin')}</string><key>CSTATE_RUNNER_SERVICE</key><string>1</string>${kept(env).map(([key, value]) => `<key>${key}</key><string>${xml(value)}</string>`).join('')}</dict>
<key>RunAtLoad</key><true/><key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict><key>ThrottleInterval</key><integer>30</integer>
<key>StandardOutPath</key><string>${xml(logFile)}</string><key>StandardErrorPath</key><string>${xml(logFile)}</string>
</dict></plist>
`;
}
export const unit = (env = process.env) => `[Unit]\nDescription=cState runner\nAfter=network-online.target\n\n[Service]\nExecStart="${nodePath(env)}" "${entry}" runner start\nEnvironment="PATH=${env.PATH || '/usr/bin:/bin'}"\nEnvironment=CSTATE_RUNNER_SERVICE=1\n${kept(env).map(([key, value]) => `Environment="${key}=${value}"\n`).join('')}Restart=on-failure\nRestartSec=30\n\n[Install]\nWantedBy=default.target\n`;

export function installService() {
	if (process.platform === 'darwin') {
		fs.mkdirSync(path.dirname(mac), { recursive: true }); fs.writeFileSync(mac, plist()); call('launchctl', 'bootout', `gui/${process.getuid()}/${label}`);
		let answer;
		// launchd refuses the new service while the process of the old one still ends.
		for (let turn = 0; turn < 20; turn++) { answer = call('launchctl', 'bootstrap', `gui/${process.getuid()}`, mac); if (!answer.status) break; Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 500); }
		if (answer.status) throw new CStateError(`launchctl did not start it: ${answer.stderr.trim()}`); return { file: mac, log: logFile };
	}
	if (process.platform !== 'linux') throw new CStateError('The service works on macOS and Linux.');
	fs.mkdirSync(path.dirname(linux), { recursive: true }); fs.writeFileSync(linux, unit()); call('systemctl', '--user', 'daemon-reload'); const answer = call('systemctl', '--user', 'enable', '--now', 'cstate-runner.service'); if (answer.status) throw new CStateError(`systemd did not start it: ${answer.stderr.trim()}${/connect to (user scope )?bus/i.test(answer.stderr) ? `\nThis user has no systemd session. As root, run: loginctl enable-linger ${os.userInfo().username}. Then install the service again.` : ''}`);
	return { file: linux, log: 'journalctl --user -u cstate-runner', hint: `To keep it at work after you sign out, run: loginctl enable-linger ${os.userInfo().username}` };
}
export function removeService() {
	if (process.platform === 'darwin') { call('launchctl', 'bootout', `gui/${process.getuid()}/${label}`); if (!fs.existsSync(mac)) return false; fs.rmSync(mac); return true; }
	call('systemctl', '--user', 'disable', '--now', 'cstate-runner.service'); if (!fs.existsSync(linux)) return false; fs.rmSync(linux); call('systemctl', '--user', 'daemon-reload'); return true;
}
export const serviceState = () => process.platform === 'darwin' ? (fs.existsSync(mac) ? call('launchctl', 'print', `gui/${process.getuid()}/${label}`).stdout?.match(/state = (.+)/)?.[1] || 'installed, not loaded' : 'not installed') : fs.existsSync(linux) ? call('systemctl', '--user', 'is-active', 'cstate-runner.service').stdout.trim() || 'installed, state unknown' : 'not installed';
