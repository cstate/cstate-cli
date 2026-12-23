// cState health helper for Node.js 20 or later. Copy it into your app. It has no dependencies.
// Start your app with:  CSTATE_HEALTH=/run/api-health node --import ./cstate-health.mjs server.js
// Each process opens one socket in that folder. A connection gets four numbers and nothing about your users.
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import v8 from 'node:v8';
import { monitorEventLoopDelay, performance } from 'node:perf_hooks';
import { isMainThread } from 'node:worker_threads';

const folder = process.env.CSTATE_HEALTH;
if (folder && isMainThread) {
	const step = 20, delay = monitorEventLoopDelay({ resolution: step }); delay.enable();
	let before = performance.eventLoopUtilization(), last = { busy: 0, lag_ms: 0 };
	// The numbers cover the last 10 seconds.
	setInterval(() => {
		const now = performance.eventLoopUtilization();
		last = { busy: Math.round(performance.eventLoopUtilization(now, before).utilization * 100), lag_ms: Math.max(0, Math.round(delay.percentile(90) / 1e6 - step)) };
		before = now; delay.reset();
	}, 10000).unref();

	const file = path.join(folder, `${process.pid}.sock`), remove = name => { try { fs.unlinkSync(name); } catch { /* gone already */ } };
	const server = net.createServer(socket => {
		socket.on('error', () => {});
		const heap = v8.getHeapStatistics();
		socket.end(JSON.stringify({ runtime: 'node', pid: process.pid, ...last, memory: Math.round(heap.used_heap_size / heap.heap_size_limit * 100) }));
	});
	// Health must never stop the app.
	server.on('error', error => console.error(`cState health is off: ${error.message}`));
	try {
		fs.mkdirSync(folder, { recursive: true, mode: 0o750 });
		// Sockets that a killed process left behind.
		for (const name of fs.readdirSync(folder).filter(item => item.endsWith('.sock'))) net.connect(path.join(folder, name)).on('error', error => { if (error.code === 'ECONNREFUSED' && name !== `${process.pid}.sock`) remove(path.join(folder, name)); }).on('connect', function () { this.destroy(); }).unref();
		remove(file); server.listen(file).unref(); process.on('exit', () => remove(file));
	} catch (error) { console.error(`cState health is off: ${error.message}`); }
}
