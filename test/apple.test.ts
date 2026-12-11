import { describe, expect, test } from 'bun:test';
import { selectorLabel } from '../src/drivers/apple';

describe('selectorLabel', () => {
	test('reads an #id, with or without full stops', () => {
		expect(selectorLabel('#save')).toBe('save');
		expect(selectorLabel('#app.workspaces')).toBe('app.workspaces');
		expect(selectorLabel('#toolbar.new-note_2')).toBe('toolbar.new-note_2');
	});

	test('leaves CSS that is more than an id as it is', () => {
		expect(selectorLabel('#list .row')).toBe('#list .row');
		expect(selectorLabel('#a > b')).toBe('#a > b');
	});

	test('reads names, text= and aria-label', () => {
		expect(selectorLabel('role=button[name="Save"]')).toBe('Save');
		expect(selectorLabel('text=Save draft')).toBe('Save draft');
		expect(selectorLabel('[aria-label="Close"]')).toBe('Close');
	});
});
