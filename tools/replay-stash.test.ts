import { expect, mock, test } from 'bun:test';

// The stash bounds: 256 handlers per Steam session, 12 diagnostic candidates per toast.
const logs: string[] = [];
mock.module('millennium', () => ({
	ffi: (name: string) => async (...args: string[]) => { if (name === 'Log') logs.push(args[0]!); return 'ok'; },
}));
const { stashToastHandler, canReplayHandler, inspectReplayStash } = await import('../frontend/replay');

/** A painted toast whose portal holds the given click handlers, one fiber each. */
function toastWindow(handlers: (() => void)[]): Window {
	const doc: any = {};
	const portal: any = { tag: 4, stateNode: { containerInfo: { ownerDocument: doc } }, memoizedProps: {} };
	let previous: any = null;
	for (const onClick of handlers) {
		const fiber = { memoizedProps: { onClick }, return: portal, sibling: null as any };
		if (previous) previous.sibling = fiber; else portal.child = fiber;
		previous = fiber;
	}
	doc.querySelectorAll = () => [{ __reactFiber$test: portal }];
	return { document: doc } as unknown as Window;
}

test('the stash keeps the latest 256 handlers and evicts the oldest', () => {
	const tokens = Array.from({ length: 257 }, (_, i) => `token-${i}`);
	tokens.forEach((token, i) => expect(stashToastHandler(toastWindow([() => {}]), `notificationtoasts_${i}_desktop`, token)).toBe(true));
	expect(canReplayHandler(tokens[0]!, 0, 0)).toBe(false);
	expect(canReplayHandler(tokens[1]!, 0, 0)).toBe(true);
	expect(canReplayHandler(tokens[256]!, 0, 0)).toBe(true);
});

test('an ambiguous toast logs and retains at most 12 candidates', () => {
	logs.length = 0;
	const name = 'notificationtoasts_900_desktop';
	expect(stashToastHandler(toastWindow(Array.from({ length: 20 }, () => () => {})), name, 'ambiguous')).toBe(false);
	expect(logs.filter((line) => line.startsWith(`replay: candidate ${name} #`))).toHaveLength(12);
	expect(logs).toContain(`replay: candidate ${name} +8 more`);
	logs.length = 0;
	inspectReplayStash();
	expect(logs.filter((line) => line.startsWith(`replay: stash ${name} #`))).toHaveLength(12);
});
