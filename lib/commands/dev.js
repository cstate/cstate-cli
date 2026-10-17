import { runHugoCommand } from '../hugo.js';

export default function dev(args = []) {
	return runHugoCommand('server', ['--theme=cstate', '--themesDir=../..', ...args]);
}
