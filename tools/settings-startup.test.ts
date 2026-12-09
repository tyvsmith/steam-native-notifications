import { expect, mock, test } from 'bun:test';

// A toast that paints before Millennium answers the first settings read.
let releaseSettings!: (values: Record<string, unknown>) => void;
const firstRead = new Promise<Record<string, unknown>>((resolve) => { releaseSettings = resolve; });
const notifications: string[][] = [];
const logs: string[] = [];
let onPopup: (popup: any) => void;
mock.module('../frontend/millennium-diagnostics', () => ({ startMillenniumDiagnostics: () => () => {}, receiveControl: () => {} }));
mock.module('millennium', () => ({
	definePlugin: (fn: any) => fn,
	IconsModule: {},
	pluginConfig: { getAll: () => firstRead, set: async () => {} },
	subscribePluginConfig: () => () => {},
	findModuleExport: (): undefined => undefined,
	ffi: (name: string) => (...args: string[]) => {
		if (name === 'Notify') { notifications.push(args); return Promise.resolve('ok'); }
		if (name === 'Log') logs.push(args[0]!);
		return Promise.resolve(name === 'Platform' ? 'linux' : '{}');
	},
}));
Reflect.set(globalThis, 'window', { setInterval: () => 1, clearInterval() {} });
Reflect.set(globalThis, 'g_PopupManager', {
	AddPopupCreatedCallback(callback: typeof onPopup) { onPopup = callback; return { Unregister() {} }; },
	AddPopupDestroyedCallback() { return { Unregister() {} }; },
});
const { startNativeNotifications } = await import('../frontend/runtime');
startNativeNotifications();

async function flush() { for (let i = 0; i < 20; i++) await Promise.resolve(); }

test('a toast captured before settings load uses the loaded settings, with its handler stashed first', async () => {
	const doc: any = { body: { innerText: 'Download complete\nAircar' }, images: [] };
	const fiber = { tag: 4, stateNode: { containerInfo: { ownerDocument: doc } }, memoizedProps: { onClick() {} } };
	doc.querySelectorAll = () => [{ __reactFiber$test: fiber }];
	onPopup({ window: { name: 'notificationtoasts_1_desktop', closed: false, document: doc, close() {} } });
	await flush();
	expect(logs.some((line) => line.includes('stashed=onClick'))).toBe(true);
	expect(notifications).toHaveLength(0);
	// Steam can unmount the popup while the store answers.
	doc.querySelectorAll = (): unknown[] => [];
	releaseSettings({ notifyOutsideGame: false, showSteamOutsideGame: true });
	await flush();
	expect(notifications).toHaveLength(0);
	expect(logs.some((line) => line.includes('notificationtoasts_1_desktop ->') && line.includes('suppressed'))).toBe(true);
});
