/**
 * Builds: a checkout without a build's incremental state starts from another checkout's (macOS), and the time each
 * part of getting ready took is written down for the summary.
 */
import { afterAll, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ensureBuilt } from '../src/engine/build.ts';
import { readyLine } from '../src/output/manifest.ts';
import type { Timing } from '../src/types.ts';

const home = mkdtempSync(join(tmpdir(), 'facetshot-home-'));
const before = process.env.FACETSHOT_HOME;
process.env.FACETSHOT_HOME = home;
afterAll(() => {
	process.env.FACETSHOT_HOME = before;
	rmSync(home, { recursive: true, force: true });
});

function checkout(): { root: string; timings: Timing[]; log: string[] } {
	const root = mkdtempSync(join(tmpdir(), 'facetshot-checkout-'));
	mkdirSync(join(root, 'src'));
	return { root, timings: [], log: [] };
}

// A build that keeps state in derived/ and says whether it found any there when it began.
const step = {
	cmd: 'mkdir -p derived && (test -f derived/state && echo warm > started || echo cold > started) && echo kept > derived/state && touch app',
	inputs: ['src'],
	output: 'app',
	seed: 'derived'
};

test.skipIf(process.platform !== 'darwin')(
	"a second checkout's first build starts from the first one's state, and the time is written down",
	async () => {
		const first = checkout();
		const ctx = (each: ReturnType<typeof checkout>) => ({
			root: each.root,
			stateDir: join(each.root, '.facetshot'),
			values: {},
			log: (line: string) => each.log.push(line),
			timings: each.timings
		});
		const one = await ensureBuilt('app', step, ctx(first));
		expect(one.cached).toBe(false);
		expect(readFileSync(join(first.root, 'started'), 'utf8').trim()).toBe('cold');
		expect(first.timings).toEqual([expect.objectContaining({ what: 'build app' })]);

		const second = checkout();
		const two = await ensureBuilt('app', step, ctx(second));
		expect(two.seeded).toBe(true);
		expect(readFileSync(join(second.root, 'started'), 'utf8').trim()).toBe('warm');
		expect(second.log.join('\n')).toContain("from another checkout's build");
		expect(second.timings[0]).toMatchObject({ what: 'build app', seeded: true });

		// Nothing changed: cached, and said so.
		const again = await ensureBuilt('app', step, ctx(second));
		expect(again.cached).toBe(true);
		expect(second.timings[1]).toMatchObject({ what: 'build app', cached: true });
		// A checkout that has its own state already keeps it.
		const third = checkout();
		mkdirSync(join(third.root, 'derived'));
		Bun.write(join(third.root, 'derived', 'mine'), 'x');
		await ensureBuilt('app', step, ctx(third));
		expect(existsSync(join(third.root, 'derived', 'mine'))).toBe(true);
		expect(readFileSync(join(third.root, 'started'), 'utf8').trim()).toBe('cold');
	},
	60_000
);

test('the summary says what getting ready went on, the slow parts first', () => {
	expect(
		readyLine({
			prepareMs: 190_000,
			timings: [
				{ what: 'api', ms: 4100 },
				{ what: 'build web', ms: 5, cached: true },
				{ what: 'build apple-ios', ms: 182_000, waitedMs: 96_000, seeded: true },
				{ what: 'test data', ms: 600 },
				{ what: 'other', ms: 20 }
			]
		})
	).toBe(
		"Getting ready: build apple-ios 182s (96s waiting for another checkout's build) (started from another checkout's), api 4.1s, test data 0.6s, cached: build web"
	);
	expect(readyLine({ prepareMs: 300, timings: [{ what: 'api', ms: 200 }] })).toBeUndefined();
});
