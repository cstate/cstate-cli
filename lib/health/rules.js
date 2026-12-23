// What counts as a problem. Each rule says how long it must last, so one busy moment is not an alert.
const words = { php: 'PHP', node: 'Node', rust: 'The Rust app', laravel: 'Laravel' };
const span = seconds => seconds < 120 ? `${Math.round(seconds)} seconds` : seconds < 7200 ? `${Math.round(seconds / 60)} minutes` : `${Math.round(seconds / 3600)} hours`;
const many = (count, one, more) => `${count} ${count === 1 ? one : more}`;

export function judge(check, now) {
	const it = words[check.type], rules = [];
	const add = (id, on, after, level, title, message) => rules.push({ id, on, after, level, title, message });
	add('down', now.state === 'down', 30, 'critical', `${it} is not running`, now.reason);
	add('silent', now.state === 'silent' || now.silent > 0, 30, 'critical', check.type === 'php' ? 'PHP does not answer' : `${it} is blocked`, now.silent && now.processes > 1 ? `${now.silent} of ${now.processes} processes do not answer.` : now.reason || 'It does not answer within 3 seconds. Look for a long calculation or a call that blocks.');
	add('blind', now.state === 'blind', 300, 'normal', `cState cannot check ${it === words.rust ? 'the Rust app' : it}`, now.reason);
	// Without numbers the other rules keep the state that they had.
	if (!now.ok) return rules;
	if (check.type === 'php') {
		const load = `${now.busy} of ${many(now.workers, 'worker is', 'workers are')} busy`;
		// null: this system does not say how many requests wait. Then a full pool is the sign.
		add('waiting', now.waiting === null ? now.busy >= now.workers : now.waiting > 0, 30, 'time-sensitive', now.waiting === null ? 'All PHP workers are busy' : `${many(now.waiting, 'request waits', 'requests wait')} for a PHP worker`, `${load}. Visitors see a slow site. Look for slow pages first, then raise pm.max_children if the memory allows it.`);
		add('busy', now.busy / now.workers * 100 >= check.busy, 180, 'normal', 'Almost all PHP workers are busy', `${load} for 3 minutes. The next visitors may have to wait.`);
	}
	if (check.type === 'node' || check.type === 'rust') {
		if (now.lag !== null) add('lag', now.lag >= check.lag_ms, 30, 'time-sensitive', `${it} is slow to respond`, `Each request waits about ${Math.round(now.lag)} ms before the app starts on it. Look for code that blocks ${check.type === 'node' ? 'the event loop' : 'a worker thread'}.`);
		if (now.busy !== null) add('busy', now.busy >= check.busy, 180, 'normal', `${it} works at its limit`, `It was ${Math.round(now.busy)}% busy for 3 minutes.`);
		if (now.memory !== null && check.memory) add('memory', now.memory >= check.memory, 180, 'time-sensitive', `${it} is almost out of memory`, `The heap is ${Math.round(now.memory)}% full. Node stops when it is full.`);
	}
	if (check.type === 'laravel') {
		add('scheduler', now.age > 5 * 60000, 30, 'time-sensitive', 'The Laravel scheduler does not run', `The last look at the queues was ${span(now.age / 1000)} ago.`);
		const worst = now.queues.reduce((most, queue) => queue.wait > (most?.wait || 0) ? queue : most, null);
		add('jobs', !!worst && worst.wait >= check.wait_minutes * 60, 60, 'time-sensitive', `Jobs are stuck in the queue ${worst?.name}`, worst && `The oldest job has waited ${span(worst.wait)}. ${many(worst.pending, 'job waits', 'jobs wait')}. Check that a queue worker runs.`);
	}
	return rules;
}

// One line for people: what cState saw.
export function describe(check, now) {
	if (!now.ok) return now.reason;
	if (check.type === 'php') return `${now.busy} of ${now.workers} workers busy${now.waiting === null ? '' : `, ${now.waiting} waiting`}. Limit reached ${many(now.full, 'time', 'times')} since the last start of PHP`;
	if (check.type === 'laravel') return now.queues.map(queue => `${queue.name}: ${many(queue.pending, 'job waits', 'jobs wait')}${queue.wait ? `, the oldest for ${span(queue.wait)}` : ''}`).join('; ') || `no look at the queues for ${span(now.age / 1000)}`;
	return [many(now.processes, 'process', 'processes'), now.silent && `${now.silent} without an answer`, now.busy !== null && `${Math.round(now.busy)}% busy`, now.lag !== null && `${Math.round(now.lag)} ms delay`, now.memory !== null && `heap ${Math.round(now.memory)}% full`].filter(Boolean).join(', ');
}
