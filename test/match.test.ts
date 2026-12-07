/**
 * One flow for web, iOS and Mac: plain words name an element everywhere, a toggle answers to switch, checkbox and
 * toggle alike, names compare as read (Unicode composition, spacing, case), a tap on a desktop page is a click, and a
 * step that finds nothing names what's closest. The web part needs Playwright's Chromium (facetshot setup).
 */
import { afterAll, beforeAll, expect, test } from 'bun:test';
import { chromium, type Browser } from 'playwright';
import { doStep } from '../src/flows.ts';
import { candidatesText, nearest, plainWords, readable, snapshotCandidates } from '../src/match.ts';
import { matcher, type AxNode } from '../src/drivers/mac-ui.ts';

test('plain words are names; selectors stay selectors', () => {
	for (const words of ['Save draft', '새 음성 메모', 'Save', 'Note: draft', "Don't save"])
		expect(plainWords(words)).toBe(true);
	for (const selector of [
		'button',
		'main',
		'#save',
		'.toolbar button',
		'text=Save',
		"role=button[name='Save']",
		'h1, h2',
		'a:hover',
		'e12',
		'"Save"',
		'@10,20'
	])
		expect(plainWords(selector)).toBe(false);
});

test('names compare as a person reads them', () => {
	// 받아쓰기 decomposed (as some systems write it) and composed.
	expect(readable('받아쓰기'.normalize('NFD'))).toBe(readable('받아쓰기'));
	expect(readable('  Save\n draft ')).toBe('save draft');
});

test('the closest names on screen, for a step that found nothing', () => {
	const screen = [
		{ role: 'button', name: '받아쓴 글 고치기 ' },
		{ role: 'switch', name: '받아쓰기' },
		{ role: 'button', name: 'Settings' },
		{ role: 'text', name: 'A long paragraph about nothing in particular' }
	];
	expect(nearest('받아쓰기 켜기', screen).map((each) => each.name)).toEqual(['받아쓰기']);
	expect(candidatesText("role=button[name='Setings']", screen)).toBe(
		' Closest on screen: button "Settings".'
	);
	expect(candidatesText('#nothing-like-it', screen)).toBe('');
});

test('Mac windows and simulators: plain names, toggles under any role, composed and decomposed names', () => {
	const node = (role: string, name: string, extra: Partial<AxNode> = {}): AxNode => ({
		path: '0',
		depth: 0,
		role,
		name,
		...extra
	});
	const toggle = node('AXCheckBox', '받아쓰기'.normalize('NFD'), { subrole: 'AXSwitch' });
	expect(matcher('받아쓰기')(toggle)).toBe(true);
	expect(matcher('role=switch[name="받아쓰기"]')(toggle)).toBe(true);
	expect(matcher('role=checkbox[name="받아쓰기"]')(toggle)).toBe(true);
	expect(matcher('role=toggle[name="받아쓰기"]')(toggle)).toBe(true);
	expect(matcher('role=button[name="받아쓰기"]')(toggle)).toBe(false);
	expect(matcher('새 음성 메모')(node('AXButton', '새 음성 메모'))).toBe(true);
	expect(matcher('"Save"')(node('AXButton', 'save'))).toBe(true);
	expect(() => matcher('#save')).toThrow('its name');
});

test("an accessibility snapshot's elements, for the closest names", () => {
	const snapshot =
		'- main:\n  - button "Save \\"draft\\"" [ref=e2]\n  - checkbox "받아쓰기" [checked]\n  - text: plain';
	expect(snapshotCandidates(snapshot)).toEqual([
		{ role: 'button', name: 'Save "draft"' },
		{ role: 'checkbox', name: '받아쓰기' }
	]);
});

let browser: Browser;
beforeAll(async () => {
	browser = await chromium.launch();
});
afterAll(async () => {
	await browser?.close();
});

const PAGE = `<main>
	<p id="out">0</p>
	<button onclick="out.textContent = Number(out.textContent) + 1">Save draft</button>
	<button aria-label="새 음성 메모" onclick="out.textContent = 'memo'">+</button>
	<label><input type="checkbox" id="dictation"> 받아쓰기</label>
	<button role="switch" aria-checked="false" aria-label="Sync" onclick="this.setAttribute('aria-checked', 'true')">○</button>
</main>`;

test('web: one flow on a desktop page: taps click, plain words, toggles under either role', async () => {
	const page = await browser.newPage({ hasTouch: false });
	await page.setContent(PAGE);
	const host = { open: async () => {} };
	await doStep(page, { tap: 'Save draft' }, host);
	await doStep(page, { tap: '@10,10' }, host);
	expect(await page.textContent('#out')).toBe('1');
	await doStep(page, { click: '새 음성 메모' }, host);
	expect(await page.textContent('#out')).toBe('memo');
	await doStep(page, { click: 'role=switch[name="받아쓰기"]' }, host);
	expect(await page.isChecked('#dictation')).toBe(true);
	await doStep(page, { click: 'role=checkbox[name="Sync"]' }, host);
	expect(await page.getAttribute('[aria-label=Sync]', 'aria-checked')).toBe('true');
	await page.close();
});

test('web: a step that finds nothing names the closest on the page', async () => {
	const page = await browser.newPage();
	await page.setContent(PAGE);
	const error = await doStep(page, { click: 'Save drafts' }, { open: async () => {} }).catch(
		(caught: Error) => caught
	);
	expect(String((error as Error).message).split('\n')[0]).toContain(
		'Closest on screen: button "Save draft"'
	);
	await page.close();
}, 30_000);
