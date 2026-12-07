import { expect, test } from 'bun:test';
import { parseArgs, progress } from '../src/cli.ts';
import type { CellResult } from '../src/types.ts';

test('targets come first and run is the default command', () => {
	expect(parseArgs(['/a', '/b', '--on', 'phone,desktop', '--as=dark'])).toEqual({
		command: 'run',
		positional: ['/a', '/b'],
		flags: { on: 'phone,desktop', as: 'dark' }
	});
});

test('--diff alone compares with the previous run', () => {
	expect(parseArgs(['/a', '--diff']).flags.diff).toBe('previous');
	expect(parseArgs(['--diff', '/a']).flags.diff).toBe('previous');
	// A word after --diff is a target, never the baseline's name: that is written --diff=main.
	expect(parseArgs(['--diff', 'app:/inbox'])).toMatchObject({ positional: ['app:/inbox'] });
	expect(parseArgs(['/a', '--diff=main']).flags.diff).toBe('main');
});

test('a word in front is a command', () => {
	expect(parseArgs(['check', '/a']).command).toBe('check');
	expect(parseArgs(['-p', 'full', '/a']).flags.profile).toBe('full');
});

test('outside a terminal, a failure reason is written once and its repeats point back at it', () => {
	const out: string[] = [];
	const view = progress((text) => out.push(text), false);
	const cell = (device: string, error?: string): CellResult => ({
		screen: 'home',
		target: '/',
		device,
		variant: 'light',
		status: error ? 'failed' : 'ok',
		ms: 0,
		error
	});
	view.cell(cell('phone', 'step 2 failed: Timeout'), 1, 4);
	view.cell(cell('tablet'), 2, 4);
	view.cell(cell('desktop', 'step 2 failed: Timeout'), 3, 4);
	view.cell(cell('mac', 'Simulator would not boot'), 4, 4);
	expect(out).toEqual([
		'✗ 1/4 home phone/light: step 2 failed: Timeout\n',
		'✗ 3/4 home desktop/light: same as home phone/light\n',
		'✗ 4/4 home mac/light: Simulator would not boot\n'
	]);
});
