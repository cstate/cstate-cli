// Keeps the health check at work on a Linux server. It runs as root because PHP and app sockets belong to other users,
// but it may write only its own small state file, and it keeps one right of root: to open those sockets.
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { CStateError } from '../agent/client.js';
import { nodePath } from '../runner/service.js';

const name = 'cstate-health.service', file = `/etc/systemd/system/${name}`, entry = fileURLToPath(new URL('../../bin/cstate.js', import.meta.url));
const call = (...argv) => spawnSync('systemctl', argv, { encoding: 'utf8' });

export const unit = (env = process.env) => `[Unit]
Description=cState health
After=network-online.target
Wants=network-online.target

[Service]
ExecStart="${nodePath(env)}" "${entry}" health start
Restart=always
RestartSec=15
StateDirectory=cstate-health
StateDirectoryMode=0700
Nice=5
NoNewPrivileges=true
CapabilityBoundingSet=CAP_DAC_OVERRIDE
ProtectSystem=strict
ProtectHome=read-only
PrivateDevices=true
ProtectKernelTunables=true
ProtectKernelModules=true
ProtectControlGroups=true
RestrictAddressFamilies=AF_UNIX AF_INET AF_INET6 AF_NETLINK
RestrictNamespaces=true

[Install]
WantedBy=multi-user.target
`;
const need = () => { if (process.platform !== 'linux' || process.getuid() !== 0) throw new CStateError('The service needs Linux with systemd, and root. Elsewhere, run: cstate health start'); };
const must = (...argv) => { const answer = call(...argv); if (answer.error || answer.status) throw new CStateError(`systemd did not do it: ${(answer.stderr || answer.error?.message || '').trim()}`); };

export function installService() { need(); fs.writeFileSync(file, unit()); must('daemon-reload'); must('enable', name); must('restart', name); return { file, log: `journalctl -u ${name.replace('.service', '')}` }; }
export function removeService() { need(); if (!fs.existsSync(file)) return false; call('disable', '--now', name); fs.rmSync(file); call('daemon-reload'); return true; }
