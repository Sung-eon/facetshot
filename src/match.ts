/**
 * Naming an element the same way on every platform: a control's role family (a toggle is a switch on one platform
 * and a checkbox on another), names compared as a person reads them (Unicode-normalised, spacing folded, any case),
 * plain words as a name, and, when nothing matches, the closest names on screen.
 */

/** Roles that are one control under different names: a toggle is `switch` on iOS and Mac, often `checkbox` on the web. */
const FAMILIES: string[][] = [['switch', 'checkbox', 'toggle']];

/** The roles a role written in a step stands for: itself, and the rest of its family. */
export function roleFamily(role: string): string[] {
	return FAMILIES.find((family) => family.includes(role)) ?? [role];
}

/** Whether an element's role answers to a role written in a step. */
export function sameRole(wanted: string, actual: string): boolean {
	return roleFamily(wanted).includes(actual);
}

/**
 * A name as a person reads it: NFC (a Hangul or accented name typed on one system and drawn by another can differ in
 * composition), runs of spacing as one space, no spacing at the ends, any case.
 */
export function readable(name: string): string {
	return name.normalize('NFC').replace(/\s+/g, ' ').trim().toLowerCase();
}

/**
 * Whether a target is plain words (`Save draft`, `새 음성 메모`) rather than a selector: no selector syntax, and not a
 * single lowercase word, which is a tag name (`button`, `main`) to CSS. Plain words name an element by its name or
 * label on every platform.
 */
export function plainWords(target: string): boolean {
	const text = target.trim();
	if (!text || /^['"]/.test(text) || /[#[\]=>()*~+"/@,]/.test(text)) return false;
	// `.name` and `:state` are CSS; a full stop or a colon followed by a space ("Note: draft") is prose.
	if (/[.:][A-Za-z_-]/.test(text)) return false;
	if (/^(?:f\d+)?e\d+$/.test(text)) return false;
	return /\s/.test(text) || /[^\x00-\x7f]/.test(text) || /[A-Z]/.test(text);
}

/** How far apart two strings are: the number of single-character edits between them. */
export function distance(a: string, b: string): number {
	if (a === b) return 0;
	const previous = Array.from({ length: b.length + 1 }, (_, i) => i);
	for (let i = 1; i <= a.length; i += 1) {
		let diagonal = previous[0];
		previous[0] = i;
		for (let j = 1; j <= b.length; j += 1) {
			const above = previous[j];
			previous[j] = Math.min(
				previous[j] + 1,
				previous[j - 1] + 1,
				diagonal + (a[i - 1] === b[j - 1] ? 0 : 1)
			);
			diagonal = above;
		}
	}
	return previous[b.length];
}

export interface Candidate {
	role: string;
	name: string;
}

/**
 * The elements on screen whose names come closest to the one a step wanted, for a failure message: names containing
 * it (or contained in it) first, then by edit distance; only names close enough to be a likely slip.
 */
export function nearest(wanted: string, candidates: Candidate[], count = 5): Candidate[] {
	const target = readable(wanted);
	if (!target) return [];
	const scored = new Map<string, { candidate: Candidate; score: number }>();
	for (const candidate of candidates) {
		const name = readable(candidate.name);
		if (!name) continue;
		const contains = name.includes(target) || target.includes(name);
		const score = contains ? Math.abs(name.length - target.length) / 100 : distance(name, target);
		if (!contains && score > Math.max(2, Math.ceil(target.length / 2))) continue;
		const key = `${candidate.role}\n${name}`;
		const known = scored.get(key);
		if (!known || score < known.score) scored.set(key, { candidate, score });
	}
	return [...scored.values()]
		.sort((a, b) => a.score - b.score)
		.slice(0, count)
		.map(({ candidate }) => candidate);
}

/** The name a step's target asks for, if it names one: `role=x[name="Save"]`, `text=Save`, `label=Save` or plain words. */
export function wantedName(target: string): string | undefined {
	const text = target.trim();
	const named = /name\s*=\s*(["'])(.*?)\1/.exec(text);
	if (named) return named[2];
	const byText = /^(?:text|label|title|placeholder|alt)=(["']?)(.*)\1$/.exec(text);
	if (byText) return byText[2];
	if (plainWords(text)) return text;
	return undefined;
}

/** "On screen instead: button "Save", switch "Dictation"" for a failure message, or nothing when nothing is close. */
export function candidatesText(target: string, candidates: Candidate[]): string {
	const wanted = wantedName(target);
	const close = wanted ? nearest(wanted, candidates) : [];
	return close.length
		? ` Closest on screen: ${close.map((each) => `${each.role} "${each.name}"`).join(', ')}.`
		: '';
}

/** Elements as an accessibility snapshot lists them (`- button "Save" [ref=e3]`): Playwright's `ariaSnapshot`. */
export function snapshotCandidates(snapshot: string): Candidate[] {
	const out: Candidate[] = [];
	for (const line of snapshot.split('\n')) {
		const found = /^\s*- ([\w-]+) "((?:[^"\\]|\\.)*)"/.exec(line);
		if (found) out.push({ role: found[1], name: found[2].replace(/\\(.)/g, '$1') });
	}
	return out;
}
