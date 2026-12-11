import { describe, expect, test } from 'bun:test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { settle } from '../src/drivers/apple';
import { pausesOf } from '../src/flows';
import { pausedLine } from '../src/output/manifest';

describe('waiting after a step', () => {
	test('settle takes two same screenshots only after min ms', async () => {
		const folder = mkdtempSync(join(tmpdir(), 'facetshot-settle-'));
		let taken = 0;
		const take = async (file: string) => {
			taken += 1;
			writeFileSync(file, 'same');
		};
		const quick = await settle(take, join(folder, 'a.png'), { gap: 20, cap: 2000 });
		expect(quick.stable).toBe(true);
		expect(taken).toBe(2);
		taken = 0;
		const after = await settle(take, join(folder, 'b.png'), { gap: 20, cap: 2000, min: 200 });
		expect(after.stable).toBe(true);
		expect(after.ms).toBeGreaterThanOrEqual(200);
		expect(taken).toBeGreaterThan(2);
	});

	test('a run says how long flows paused, once it is worth saying', () => {
		expect(
			pausesOf({
				name: 'f',
				start: '/',
				steps: [{ wait: '2000' }, { click: 'Save' }, { wait: 'text=Saved' }, { wait: '800' }]
			} as never)
		).toBe(2800);
		expect(pausedLine({ pausedMs: 2000 })).toBeUndefined();
		expect(pausedLine({ pausedMs: 46_800 })).toContain('Fixed pauses: 47s');
	});
});
