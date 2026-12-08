import { expect, mock, test } from 'bun:test';

const calls: Array<{ method: string; args: unknown[] }> = [];
const replies: Record<string, unknown> = {};
let stored: Record<string, unknown> = {};
const listeners = new Set<(key: string, value: unknown) => void>();
mock.module('millennium', () => ({
	ffi: (method: string) => async (...args: unknown[]) => { calls.push({ method, args }); return replies[method]; },
	pluginConfig: {
		getAll: async () => ({ ...stored }),
		set: async (key: string, value: unknown) => { stored[key] = value; for (const listener of listeners) listener(key, value); },
	},
	subscribePluginConfig: (listener: (key: string, value: unknown) => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
}));
const backend = await import('../frontend/backend');
const { DEFAULTS, refreshSettings, subscribeSettings, writeSettings } = await import('../frontend/settings');

test('notify passes five positional arguments and decodes the acknowledgement once', async () => {
	replies.Notify = 'ok';
	expect(await backend.notify('title', 'body', 'image', 'steam://steam-native-notifications/notification/e30', true)).toBe('ok');
	expect(calls.at(-1)).toEqual({ method: 'Notify', args: ['title', 'body', 'image', 'steam://steam-native-notifications/notification/e30', 'true'] });
	for (const reply of ['unavailable', 'unsupported']) { replies.Notify = reply; expect(await backend.notify('', '', '', '', false)).toBe(reply as any); }
	// A quoted or unknown answer is not an acknowledgement: Steam keeps its toast.
	for (const reply of ['"ok"', undefined, null, 'OK']) { replies.Notify = reply; expect(await backend.notify('', '', '', '', false)).toBe('unavailable'); }
});

test('identity, platform and host focus decode to their domains', async () => {
	replies.Identity = '{"steamid64":"76561198000000001"}';
	expect(await backend.identity()).toBe('76561198000000001');
	for (const reply of ['{}', '{"steamid64":null}', 'broken', undefined]) { replies.Identity = reply; expect(await backend.identity()).toBeNull(); }
	for (const reply of ['linux', 'windows', 'macos']) { replies.Platform = reply; expect(await backend.platform()).toBe(reply as any); }
	for (const reply of ['"linux"', 'other', undefined]) { replies.Platform = reply; expect(await backend.platform()).toBe('unknown'); }
	for (const reply of ['game', 'desktop']) { replies.GameHostFocus = reply; expect(await backend.gameHostFocus(570)).toBe(reply as any); }
	replies.GameHostFocus = 'maybe'; expect(await backend.gameHostFocus(570)).toBe('unknown');
	expect(calls.at(-1)).toEqual({ method: 'GameHostFocus', args: [570] });
});

test('settings read, write and subscribe through the config store', async () => {
	stored = {};
	expect(await refreshSettings()).toEqual(DEFAULTS);
	stored = { notifyOutsideGame: false, devFire: 'true' };
	expect(await refreshSettings()).toEqual({ ...DEFAULTS, notifyOutsideGame: false });
	const changes: unknown[] = []; const stop = subscribeSettings((key, value) => changes.push([key, value]));
	expect((await writeSettings({ devFire: true })).devFire).toBe(true);
	expect(changes).toEqual([['devFire', true]]);
	stop(); expect(listeners.size).toBe(0);
	stored = {}; expect(await refreshSettings()).toEqual(DEFAULTS);
	await expect(writeSettings({ devFire: 'bad' } as any)).rejects.toThrow('Invalid setting');
});
