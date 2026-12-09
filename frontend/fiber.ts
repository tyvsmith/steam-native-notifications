/**
 * The one owner of React's fiber-key convention: a rendered element carries
 * its fiber under a key named `__reactFiber$<random>`. toast.ts starts every
 * walk here and hands decode, dismissal and replay one tree, so a React
 * change that moves the convention breaks them together -- and is reported
 * once, by replay's `n=0 (no fiber key)` health line. Replay's own walk stays
 * a bounded breadth-first search rooted at the toast's portal: the SDK's
 * findInReactTree has no fiber budget or portal boundary, and rooting above
 * the portal sweeps the whole Steam UI. Import-free so the walkers stay in
 * the offline-compilable subgraph.
 */
export function firstFiber(doc: Document): any {
	for (const el of Array.from(doc.querySelectorAll('*'))) {
		const key = Object.keys(el).find((k) => k.startsWith('__reactFiber'));
		if (key) return (el as any)[key];
	}
	return null;
}
