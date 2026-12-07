/**
 * The background helper shared between checkouts: stopping it is refused while another checkout works through it,
 * and a checkout lets go of what it holds with `daemon release` (and `clean`), which stops the helper once nothing
 * else uses it. Needs Playwright's Chromium (facetshot setup).
 */
import { afterAll, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { heldByOthers } from '../src/daemon/server.ts';

const site = join(import.meta.dir, 'fixtures', 'site');
const cli = join(import.meta.dir, '..', 'src', 'cli.ts');
const home = mkdtempSync(join(tmpdir(), 'facetshot-home-'));
const elsewhere = mkdtempSync(join(tmpdir(), 'facetshot-other-'));
const env = { ...(process.env as Record<string, string>), FACETSHOT_HOME: home };
afterAll(() => {
	facetshot(site, 'daemon', 'stop', '--force');
	rmSync(join(site, '.facetshot'), { recursive: true, force: true });
	rmSync(home, { recursive: true, force: true });
	rmSync(elsewhere, { recursive: true, force: true });
});

function facetshot(cwd: string, ...args: string[]) {
	const out = spawnSync(process.execPath, ['--bun', cli, ...args], { env, cwd, encoding: 'utf8' });
	return { code: out.status, text: `${out.stdout}${out.stderr}` };
}

test('only runs and sessions of other checkouts hold the helper', () => {
	const projects = [
		{ root: '/a', running: 1 },
		{ root: '/b', running: 0 },
		{ root: '/c', running: 0 }
	];
	expect(heldByOthers(projects, [{ root: '/c' }], '/a')).toEqual(['/c']);
	expect(heldByOthers(projects, [], '/b')).toEqual(['/a']);
	expect(heldByOthers(projects, [{ root: '/a' }], '/a')).toEqual([]);
	expect(heldByOthers(projects, [], undefined)).toEqual(['/a']);
});

test("one checkout can't stop the helper under another's session; release lets go, and stops it when it was the last", async () => {
	const opened = facetshot(
		site,
		'open',
		'/second.html',
		'--on',
		'desktop',
		'--no-elements',
		'--no-screenshot'
	);
	expect(opened.code).toBe(0);
	const id = /\b(s-[0-9a-f]+)/.exec(opened.text)![1];

	// Another checkout (a folder with a config of its own).
	mkdirSync(elsewhere, { recursive: true });
	writeFileSync(join(elsewhere, 'facetshot.config.ts'), 'export default {};\n');
	const refused = facetshot(elsewhere, 'daemon', 'stop');
	expect(refused.code).toBe(3);
	expect(refused.text).toContain(site);
	expect(refused.text).toContain('daemon release');
	const machine = facetshot(elsewhere, 'clean', '--machine');
	expect(machine.code).toBe(3);
	expect(machine.text).toContain('Nothing was cleaned');

	// The other checkout's own clean leaves the session be.
	const own = facetshot(elsewhere, 'clean');
	expect(own.code).toBe(0);
	const status = facetshot(site, 'daemon', 'status');
	expect(status.text).toContain(`${site} (this checkout): 1 session`);
	expect(facetshot(site, 'look', id, '--no-elements', '--no-screenshot').code).toBe(0);

	const released = facetshot(site, 'daemon', 'release');
	expect(released.code).toBe(0);
	expect(released.text).toContain('1 session');
	expect(released.text).toContain('stopping');
	const deadline = Date.now() + 70_000;
	while (
		Date.now() < deadline &&
		!facetshot(site, 'daemon', 'status').text.startsWith('Not running')
	)
		await Bun.sleep(250);
	expect(facetshot(site, 'daemon', 'status').text).toStartWith('Not running');
}, 120_000);
