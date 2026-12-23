// Looks again and again, and turns lasting problems into alerts. Everything it must remember is in one small file.
import fs from 'node:fs';
import path from 'node:path';
import { createClient } from '../agent/client.js';
import { look } from './read.js';
import { judge } from './rules.js';

const calm = 120, again = 3600000, share = 0.8;
const read = file => { try { return JSON.parse(fs.readFileSync(file, 'utf8')).open || {}; } catch { return {}; } };

export class Health {
	constructor(config, link, { log = console.log, now = Date.now, see = look, send } = {}) {
		Object.assign(this, { config, log, now, see, seen: new Map(), open: read(config.at.state), trouble: null });
		this.saved = JSON.stringify(this.open);
		// A key of cState Cloud starts with csa_. MonitorBot has the same API at another path.
		const route = link?.token.startsWith('csa_') ? '/api/v1/alerts' : '/v1/alerts';
		this.send = send || (link ? (what, body) => createClient(link).request('POST', what === 'open' ? route : `${route}/resolve`, body) : null);
	}
	async tick() {
		const answers = await Promise.all(this.config.checks.map(async check => ({ check, now: await this.see(check) })));
		const live = new Set(), unknown = new Set();
		for (const { check, now } of answers) { if (!now.ok) unknown.add(check.name); for (const rule of judge(check, now)) { live.add(`${check.name}/${rule.id}`); this.weigh(check, rule); } }
		// A check that left the file must not leave its alert open. A program that gives no numbers now keeps its alerts.
		for (const [id, alert] of Object.entries(this.open)) if (!live.has(id) && !unknown.has(id.split('/')[0])) alert.over = true;
		await this.deliver();
		return answers;
	}
	// A problem is real when 4 of 5 looks in its time show it. It is over after two quiet minutes.
	weigh(check, rule) {
		const id = `${check.name}/${rule.id}`, need = Math.max(2, Math.ceil(rule.after / this.config.every)), quiet = Math.max(2, Math.ceil(calm / this.config.every));
		const looks = [...(this.seen.get(id) || []), rule.on].slice(-Math.max(need, quiet)); this.seen.set(id, looks);
		const alert = this.open[id], recent = looks.slice(-need);
		if (alert) {
			if (rule.on) Object.assign(alert, { title: this.title(check, rule), message: rule.message, over: false });
			else if (looks.length >= quiet && !looks.slice(-quiet).includes(true)) alert.over = true;
		} else if (rule.on && recent.length >= need && recent.filter(Boolean).length >= need * share) {
			this.open[id] = { title: this.title(check, rule), message: rule.message, level: rule.level, sent: 0, over: false };
			this.log(`Problem: ${this.open[id].title}. ${rule.message}`);
		}
	}
	title(check, rule) { return `${check.name}: ${rule.title}`; }
	async deliver() {
		for (const [id, alert] of Object.entries(this.open)) {
			const key = `health/${this.config.name}/${id}`;
			try {
				if (alert.over) { if (alert.sent && this.send) { await this.send('resolve', { key }); this.trouble = null; } delete this.open[id]; this.log(`Over: ${alert.title}`); }
				// An alert key is free again after a day without news, so a long problem reports every hour.
				else if (this.send && this.now() - alert.sent > again) { await this.send('open', { title: alert.title, message: alert.message, level: alert.level, key, source: this.config.name }); alert.sent = this.now(); this.trouble = null; }
			} catch (error) {
				if (this.trouble !== error.message) this.log(`The alert did not go out: ${error.message} cState tries again.`);
				this.trouble = error.message; if (error.unreachable) break;
			}
		}
		if (JSON.stringify(this.open) !== this.saved) this.save();
	}
	save() {
		const { state } = this.config.at; this.saved = JSON.stringify(this.open);
		try { fs.mkdirSync(path.dirname(state), { recursive: true, mode: 0o700 }); fs.writeFileSync(`${state}.new`, JSON.stringify({ open: this.open }), { mode: 0o600 }); fs.renameSync(`${state}.new`, state); }
		catch (error) { this.log(`cState cannot write ${state}: ${error.message}`); }
	}
	async start(signal) {
		while (!signal.aborted) {
			const began = this.now(); await this.tick();
			await new Promise(resolve => { const end = () => { clearTimeout(clock); signal.removeEventListener('abort', end); resolve(); }; const clock = setTimeout(end, Math.max(1000, this.config.every * 1000 - (this.now() - began))); signal.addEventListener('abort', end); });
		}
	}
}
