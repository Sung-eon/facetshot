import { expect, test } from 'bun:test';
import { coverageGaps, summarize } from '../src/output/manifest.ts';
import type { CellResult, Manifest } from '../src/types.ts';

const cell = (device: string, variant: string, more: Partial<CellResult> = {}) =>
	({ screen: 'home', device, variant, status: 'ok', ...more }) as CellResult;

test('the device × variant combinations a run asked for but has no true screenshot of, and why', () => {
	const cells = [
		cell('iphone', 'light'),
		cell('iphone', 'large', { status: 'failed', error: 'Simulator would not boot' }),
		cell('mac', 'light'),
		cell('mac', 'large', { notes: ['Not applied in a Mac window: text size.'] }),
		cell('ipad', 'light'),
		cell('ipad', 'light', { screen: 'talk', status: 'failed', error: 'step 2 timed out' })
	];
	expect(coverageGaps({ cells })).toEqual([
		{ device: 'iphone', variant: 'large', why: 'no screenshot: Simulator would not boot' },
		{ device: 'mac', variant: 'large', why: 'Not applied in a Mac window: text size.' },
		{ device: 'ipad', variant: 'light', why: '1 of 2 screens missing: step 2 timed out' }
	]);
	const manifest = {
		cells,
		devices: ['iphone', 'mac', 'ipad'],
		variants: ['light', 'large'],
		screens: [],
		errors: [],
		counts: { ok: 4, failed: 2, skipped: 0, findings: 0 },
		ms: 1000,
		prepareMs: 0,
		out: '/x'
	} as unknown as Manifest;
	const text = summarize(manifest);
	expect(text).toContain('Not covered (3 of 6 device × variant):');
	expect(text).toContain('  iphone/large: no screenshot\n');
	expect(text).toContain('  mac/large: Not applied in a Mac window: text size.');
});
