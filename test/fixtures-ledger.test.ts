import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { alreadyGone, prepareFixtures, removeAllFixtures } from '../src/fixtures.ts';
import type { RunContext } from '../src/drivers/driver.ts';

test('an item the API says is gone leaves the ledger quietly; other failures are said and kept', async () => {
	const stateDir = mkdtempSync(join(tmpdir(), 'fs-ledger-'));
	// Written by a process that is gone, as a crashed run leaves it.
	const ledger = [
		{ owner: 999_999_999, runId: 'r1', kind: 'project', id: 'p1' },
		{ owner: 999_999_999, runId: 'r1', kind: 'page', id: 'g1' },
		{ owner: 999_999_999, runId: 'r1', kind: 'table', id: 't1' }
	];
	writeFileSync(join(stateDir, 'fixtures.ledger.json'), JSON.stringify(ledger));
	const said: string[] = [];
	const ctx = {
		stateDir,
		services: {},
		log: (line: string) => said.push(line),
		config: {
			fixtures: {
				async remove(item: { kind: string; id: string }) {
					if (item.kind === 'page') throw new Error('DELETE /pages/g1: 404 Not Found');
					if (item.kind === 'table') throw new Error('DELETE /tables/t1: 500 boom');
				}
			}
		}
	} as unknown as RunContext;
	await removeAllFixtures(ctx);
	expect(said).toEqual(["Couldn't remove table t1: DELETE /tables/t1: 500 boom"]);
	const left = JSON.parse(readFileSync(join(stateDir, 'fixtures.ledger.json'), 'utf8'));
	expect(left.map((entry: { id: string }) => entry.id)).toEqual(['t1']);
});

test('what counts as already gone', () => {
	expect(alreadyGone(new Error('DELETE /x: 404'))).toBe(true);
	expect(alreadyGone(new Error('410 Gone'))).toBe(true);
	expect(alreadyGone(new Error('Project not found'))).toBe(true);
	expect(alreadyGone(new Error('DELETE /x: 500 server error'))).toBe(false);
	expect(alreadyGone(new Error('took 4040 ms'))).toBe(false);
});

test('test data that fails says so, with the end of each service log', async () => {
	const stateDir = mkdtempSync(join(tmpdir(), 'fs-setup-'));
	mkdirSync(join(stateDir, 'logs'));
	writeFileSync(
		join(stateDir, 'logs', 'api.log'),
		'info: started\nfail: column s.WebName does not exist\n'
	);
	const ctx = {
		stateDir,
		root: stateDir,
		runId: 'r2',
		services: {},
		log: () => {},
		runtime: { memo: new Map() },
		config: {
			services: { api: { cmd: 'x' } },
			fixtures: {
				async setup() {
					throw new Error('POST /pages: 500');
				}
			}
		}
	} as unknown as RunContext;
	const error = (await prepareFixtures(ctx).catch((caught) => caught)) as Error;
	expect(error.message).toContain('Making test data failed, so no screenshot was taken');
	expect(error.message).toContain('POST /pages: 500');
	expect(error.message).toContain('column s.WebName does not exist');
});
