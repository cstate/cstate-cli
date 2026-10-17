import { execa } from 'execa';
import chalk from 'chalk';

export async function runHugoCommand(command, args = [], options = {}) {
	const forwarded = [...(command ? [command] : []), ...args];
	console.log(chalk.green(`Running: hugo ${forwarded.join(' ')}`));
	return execa('hugo', forwarded, { stdio: 'inherit', ...options });
}

export function serve(args = []) {
	return runHugoCommand('server', args);
}

export function build(args = []) {
	// Hugo builds via its root command, including on versions without `hugo build`.
	return runHugoCommand(null, args);
}
