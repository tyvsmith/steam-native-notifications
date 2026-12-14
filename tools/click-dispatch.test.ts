import { afterEach, beforeEach, expect, mock, spyOn, test } from 'bun:test';
import type { ClickEnvelope, NavCall } from '../frontend/click';

// Steam's popup manager: GetPopups(){return this.m_mapPopups.values()}.
function popupManagerOf(m_mapPopups: Map<string, any>) {
	return { m_mapPopups, GetPopups: () => m_mapPopups.values() };
}

// Keep replay, surface discovery, and dispatch real; replace only the host APIs.
const events: string[] = [];
const focusTargets: string[] = [];
let navigator: any;
let hostFocus: string | Promise<string> = 'unknown';
let openChatDialog: (browserInfo: any, account: number) => unknown;
// A game's overlay process; Steam passes it with the appid on every focus change.
const pidOf = (appid: number) => (appid === 0 ? 0 : 100000 + appid);
// Steam's window store: appid 0, or a game without an overlay, is the main window.
// An explicit pid labels the instance's events so tests can tell processes apart.
function surface(appid: number, pid?: number) {
	const label = pid === undefined ? `${appid}` : `${appid}/${pid}`;
	return {
		params: { browserInfo: { appid, m_unAppID: appid, m_unPID: pid ?? pidOf(appid) } },
		Navigator: {
			type: appid === 0 ? 'desktop' : 'desktopoverlay',
			App(id: number) { events.push(`nav:${label}:App:${id}`); },
			SteamWeb(url: string) { events.push(`nav:${label}:SteamWeb:${url}`); },
			Settings(page: string) { events.push(`nav:${label}:Settings:${page}`); },
			...navigator,
		},
	};
}
function installSteamUI() {
	const store = {
		get MainWindowInstance() { return surface(0); },
		// Steam's lookup: the newest overlay of the app, of that process unless pid is 0.
		// Without explicit overlays every game has one, owned by pidOf(appid).
		GetOverlayInstance: (appid: number, pid: number): any => [...(overlays ?? [surface(appid)])].reverse()
			.find((n) => n.params.browserInfo.m_unAppID == appid && (pid == 0 || n.params.browserInfo.m_unPID == pid)),
		// Steam's real fallback: a missing overlay answers the main window.
		GetOverlayInstanceWithFallback: (appid: number, pid: number) => store.GetOverlayInstance(appid, pid) ?? surface(0),
	};
	Reflect.set(globalThis, 'SteamUIStore', { WindowStore: store });
	Reflect.set(globalThis, 'g_FriendsUIApp', { FriendStore: { GetFriend: (account: number) => ({ OpenChatDialog: (info: any) => openChatDialog(info, account) }) } });
}

const chat = (steamid: string): NavCall => ({ call: 'ShowFriendChatDialog', args: [steamid] });
const web = (url: string): NavCall => ({ call: 'SteamWeb', args: [url] });
const app = (appid: number): NavCall => ({ call: 'App', args: [appid] });
const steamUrl = (url: string): NavCall => ({ call: 'ExecuteSteamURL', args: [url] });
const MEDIA: NavCall = { call: 'Media.Grid', args: [] };
mock.module('millennium', () => ({
	ffi: (name: string) => async (value: string, target: string) => {
		if (name === 'FocusSteam') { events.push(`focus:${value}`); focusTargets.push(target); }
		if (name === 'GameHostFocus') return hostFocus;
		return '';
	},
}));

const { dispatchClick } = await import('../frontend/clickbridge');
const { stashToastHandler, invokeReplayHandler } = await import('../frontend/replay');
const { trackOverlayFocus } = await import('../frontend/overlay');

let focusChanged: (appid: unknown, pid?: unknown) => void;
let overlays: ReturnType<typeof surface>[] | null;
let sc: any;
let intervals: Map<number, () => void>;
let clock: ReturnType<typeof spyOn>;
let now: number;
let nextInterval = 0;
let nextToken = 0;

function mainWindow() {
	Reflect.set(globalThis, 'g_PopupManager', popupManagerOf(new Map([['main', {
		window: { name: 'SP Desktop_uid0', SteamClient: { Window: { BringToFront() {} } } },
	}]])));
}

function envelope(call: NavCall | null = null, captureAppId = 0): ClickEnvelope {
	return { v: 2 as const, token: (++nextToken).toString(16).padStart(32, '0'), captureAppId, call, focus: 'main' as const };
}

function toastWindow(fn = () => { events.push('replay'); }): Window {
	const doc: any = {};
	const fiber = { tag: 4, stateNode: { containerInfo: { ownerDocument: doc } }, memoizedProps: { onClick: fn } };
	doc.querySelectorAll = () => [{ __reactFiber$test: fiber }];
	return { document: doc } as Window;
}

function capture(value: ClickEnvelope, name = 'notificationtoasts_10000_desktop', fn = () => { events.push('replay'); }) {
	expect(stashToastHandler(toastWindow(fn), name, value.token)).toBe(true);
}

async function flush() {
	for (let i = 0; i < 20; i++) await Promise.resolve();
}

async function advance(ms: number) {
	now += ms;
	for (const callback of [...intervals.values()]) callback();
	await flush();
}

beforeEach(() => {
	events.length = 0;
	focusTargets.length = 0;
	hostFocus = 'unknown';
	intervals = new Map();
	now = 100000;
	clock = spyOn(Date, 'now').mockImplementation(() => now);
	Reflect.set(globalThis, 'window', {
		setInterval(callback: () => void) { intervals.set(++nextInterval, callback); return nextInterval; },
		clearInterval(id: number) { intervals.delete(id); },
	});
	sc = {
		Overlay: { GetOverlayBrowserInfo: async (): Promise<unknown[]> => [] },
		System: { UI: { RegisterForOverlayGameWindowFocusChanged(callback: typeof focusChanged) {
			focusChanged = (appid, pid = typeof appid === 'number' ? pidOf(appid) : 0) => callback(appid, pid);
		} } },
		URL: { ExecuteSteamURL(route: string) { events.push(`url:${route}`); } },
	};
	Reflect.set(globalThis, 'SteamClient', sc);
	trackOverlayFocus();
	focusChanged(0);
	navigator = { Media: { Grid() { events.push('media'); } } };
	openChatDialog = (info: any, account: number) => { events.push(`chat:${info.appid}:${account}`); };
	overlays = null;
	installSteamUI();
	mainWindow();
});

afterEach(() => { clock.mockRestore(); });

test('desktop chat replay does not open the main window from tray', async () => {
	Reflect.set(globalThis, 'g_PopupManager', popupManagerOf(new Map()));
	const click = { ...envelope(), focus: 'chat' as const };
	capture(click);
	void dispatchClick(click);
	await flush();
	expect(events).toEqual(['replay']);
});

for (const running of [false, true]) {
	test(`desktop chat fallback does not open main window (game running=${running})`, async () => {
		Reflect.set(globalThis, 'g_PopupManager', popupManagerOf(new Map()));
		sc.Overlay.GetOverlayBrowserInfo = async () => running ? [{ appID: 570 }] : [];
		const click = { ...envelope(chat('76561197982882208')), focus: 'chat' as const };
		void dispatchClick(click);
		await flush();
		expect(events).toEqual(['chat:0:22616480']);
	});
}

test('a backgrounded Gamescope host overrides stale Steam focus before replay', async () => {
	sc.Overlay.GetOverlayBrowserInfo = async () => [{ appID: 570 }];
	focusChanged(570);
	hostFocus = 'desktop';
	const click = envelope(chat('76561198018634384'), 570);
	capture(click, 'notificationtoasts_uid570-10000_uid100570');
	await dispatchClick(click);
	expect(events).toEqual(['chat:0:58368656', 'focus:main']);
});

for (const outcome of ['game', 'desktop', 'unknown', 'reject']) {
	for (const nextFocus of [0, 730, null]) {
		test(`focus changes during a ${outcome} host probe refuse dispatch (${nextFocus})`, async () => {
			sc.Overlay.GetOverlayBrowserInfo = async () => [{ appID: 570 }, { appID: 730 }];
			focusChanged(570);
			let finish!: () => void;
			hostFocus = new Promise<string>((resolve, reject) => {
				finish = () => outcome === 'reject' ? reject(new Error('probe unavailable')) : resolve(outcome);
			});
			const click = envelope(chat('76561198018634384'), 570);
			capture(click, 'notificationtoasts_uid570-10000_uid100570');
			const pending = dispatchClick(click);
			await flush();
			focusChanged(nextFocus);
			finish();
			await pending;
			expect(events).toEqual([]);
		});
	}
}

// Millennium 3.5+ returns the Lua string itself; a quoted answer is not a host verdict.
for (const result of ['"desktop"', '"\\u0064esktop"']) {
	test(`quoted host focus keeps Steam's selection: ${result}`, async () => {
		sc.Overlay.GetOverlayBrowserInfo = async () => [{ appID: 570 }];
		focusChanged(570);
		hostFocus = result;
		await dispatchClick(envelope(chat('76561198018634384'), 570));
		expect(events).toEqual(['chat:570:58368656']);
	});
}

test('a focused Gamescope host preserves overlay replay', async () => {
	sc.Overlay.GetOverlayBrowserInfo = async () => [{ appID: 570 }];
	focusChanged(570);
	hostFocus = 'game';
	const click = envelope(null, 570);
	capture(click, 'notificationtoasts_uid570-10000_uid100570');
	await dispatchClick(click);
	expect(events).toEqual(['replay']);
});

for (const name of [
	'notificationtoasts_uidbogus-10001',
	'notificationtoasts_uid570-42_desktop',
	'notificationtoasts_vr',
]) {
	test(`an unconfirmed toast surface cannot be stashed or replayed: ${name}`, async () => {
		const click = envelope();
		expect(stashToastHandler(toastWindow(), name, click.token)).toBe(false);
		await dispatchClick(click);
		expect(invokeReplayHandler(click.token, 0, 0)).toBe(false);
		expect(events).toEqual([]);
	});
}

test('a Millennium desktop toast can be stashed and replayed', async () => {
	const click = envelope();
	capture(click, 'notificationtoasts_undefined_desktop');
	await dispatchClick(click);
	expect(events).toEqual(['replay', 'focus:main']);
});

for (const value of [null, undefined, false, true, '', ' ', 'bogus', '0', '570', -1, 0.5, NaN, Infinity, 4294967296, Number.MAX_SAFE_INTEGER + 1]) {
	test(`an invalid raw focus callback refuses dispatch: ${String(value)}`, async () => {
		const click = envelope(web('https://steamcommunity.com/example'));
		capture(click);
		sc.Overlay.GetOverlayBrowserInfo = async () => [{ appID: 570 }, { appID: 1 }];
		focusChanged(570);
		focusChanged(value);
		await dispatchClick(click);
		expect(events).toEqual([]);
	});
}

test('an invalid focus callback stays unknown even with an empty overlay list', async () => {
	const click = envelope();
	capture(click);
	focusChanged(null);
	await dispatchClick(click);
	expect(events).toEqual([]);
});

test('an out-of-range focus callback cannot select an out-of-range overlay', async () => {
	sc.Overlay.GetOverlayBrowserInfo = async () => [{ appID: 4294967296 }];
	focusChanged(4294967296);
	await dispatchClick(envelope(web('https://steamcommunity.com/example')));
	expect(events).toEqual([]);
});

test('a valid zero focus callback restores desktop after an invalid callback', async () => {
	const click = envelope();
	capture(click);
	sc.Overlay.GetOverlayBrowserInfo = async () => [{ appID: 570 }];
	focusChanged(null);
	focusChanged(0);
	await dispatchClick(click);
	expect(events).toEqual(['replay', 'focus:main']);
});

test('a tampered envelope cannot move a desktop callback onto a game', async () => {
	const click = envelope(web('https://steamcommunity.com/example'));
	capture(click);
	sc.Overlay.GetOverlayBrowserInfo = async () => [{ appID: 570 }];
	focusChanged(570);
	await dispatchClick({ ...click, captureAppId: 570 });
	expect(events).toEqual(['nav:570:SteamWeb:https://steamcommunity.com/example']);
});

test('a matching game callback still replays', async () => {
	const click = envelope(null, 570);
	capture(click, 'notificationtoasts_uid570-10001_uid100570');
	sc.Overlay.GetOverlayBrowserInfo = async () => [{ appID: 570 }];
	focusChanged(570);
	await dispatchClick(click);
	expect(events).toEqual(['replay']);
});

// Steam keys overlays by process (GetOverlayInstance(appid, pid)): a relaunched
// game's overlay is a new instance, and the old toast's handler targets the gone one.
test('a handler from an earlier game process is refused; the fallback acts on the current overlay', async () => {
	const click = envelope(web('https://steamcommunity.com/example'), 570);
	capture(click, 'notificationtoasts_uid570-10001_uid1001');
	overlays = [surface(570, 2002)];
	sc.Overlay.GetOverlayBrowserInfo = async () => [{ appID: 570 }];
	focusChanged(570, 2002);
	await dispatchClick(click);
	expect(events).toEqual(['nav:570/2002:SteamWeb:https://steamcommunity.com/example']);
});

test('with two overlays of one game the call runs on the focused process', async () => {
	overlays = [surface(570, 1001), surface(570, 2002)];
	sc.Overlay.GetOverlayBrowserInfo = async () => [{ appID: 570 }, { appID: 570 }];
	focusChanged(570, 1001);
	await dispatchClick(envelope(web('https://steamcommunity.com/example')));
	expect(events).toEqual(['nav:570/1001:SteamWeb:https://steamcommunity.com/example']);
});

test('desktop replay raises its window first while a game runs in the background', async () => {
	const click = envelope();
	capture(click);
	sc.Overlay.GetOverlayBrowserInfo = async () => [{ appID: 570 }];
	Reflect.get(globalThis, 'g_PopupManager').m_mapPopups.get('main').window.SteamClient.Window.BringToFront = () => {
		events.push('raise');
		// Raising Steam can itself generate a focus event; selection is already made.
		focusChanged(570);
	};
	await dispatchClick(click);
	expect(events).toEqual(['raise', 'replay', 'focus:main']);
});

test('desktop replay waits for a window closed to the tray', async () => {
	const click = envelope();
	capture(click);
	Reflect.set(globalThis, 'g_PopupManager', popupManagerOf(new Map()));
	const activation = dispatchClick(click);
	await flush();
	expect(events).toEqual(['url:steam://open/main']);
	mainWindow();
	await advance(250);
	await activation;
	expect(events).toEqual(['url:steam://open/main', 'replay', 'focus:main']);
});

test('desktop replay does not run when window creation times out', async () => {
	const click = envelope();
	capture(click);
	Reflect.set(globalThis, 'g_PopupManager', popupManagerOf(new Map()));
	const activation = dispatchClick(click);
	await flush();
	await advance(6250);
	await activation;
	expect(events).toEqual(['url:steam://open/main']);
});

test('an absent replay without fallback does not open a window', async () => {
	Reflect.set(globalThis, 'g_PopupManager', popupManagerOf(new Map()));
	await dispatchClick(envelope());
	expect(events).toEqual([]);
});

test('an overlay capture clicked with its game backgrounded uses desktop chat', async () => {
	const click = envelope(chat('76561198000000000'), 570);
	capture(click, 'notificationtoasts_uid570-10001_uid100570');
	sc.Overlay.GetOverlayBrowserInfo = async () => [{ appID: 570 }];
	await dispatchClick(click);
	expect(events).toEqual(['chat:0:39734272', 'focus:main']);
});

test('a tampered envelope cannot move a game callback onto desktop', async () => {
	const click = envelope(app(570), 570);
	capture(click, 'notificationtoasts_uid570-10001_uid100570');
	await dispatchClick({ ...click, captureAppId: 0 });
	expect(events).toEqual(['nav:0:App:570', 'focus:main']);
});

test('the diagnostic name lookup also enforces the stored capture surface', () => {
	const click = envelope();
	capture(click, 'notificationtoasts_12345_desktop');
	expect(invokeReplayHandler('notificationtoasts_12345_desktop', 570, 4242)).toBe(false);
	expect(events).toEqual([]);
	expect(invokeReplayHandler('notificationtoasts_12345_desktop', 0, 0)).toBe(true);
	expect(events).toEqual(['replay']);
});

test('unknown initial focus with a running game refuses dispatch', async () => {
	const click = envelope(app(570));
	capture(click);
	trackOverlayFocus();
	sc.Overlay.GetOverlayBrowserInfo = async () => [{ appID: 570 }];
	await dispatchClick(click);
	expect(events).toEqual([]);
});

test('an empty overlay list confirms desktop before the first focus event', async () => {
	const click = envelope();
	capture(click);
	trackOverlayFocus();
	await dispatchClick(click);
	expect(events).toEqual(['replay', 'focus:main']);
});

test('several running games use the positively focused overlay', async () => {
	sc.Overlay.GetOverlayBrowserInfo = async () => [{ appID: 730 }, { appID: 570 }];
	focusChanged(570);
	await dispatchClick(envelope(web('https://steamcommunity.com/example')));
	expect(events).toEqual(['nav:570:SteamWeb:https://steamcommunity.com/example']);
});

// Big Picture queues the store's web page privately; Steam's own toasts use the navigator.
test('Big Picture opens in-game web pages, settings and media the way Steam does', async () => {
	sc.Overlay.GetOverlayBrowserInfo = async () => [{ appID: 570 }];
	focusChanged(570);
	// Its Media.Grid reads e.state without a guard.
	navigator = { type: 'gamepad', SteamWeb(url: string) { events.push(`nav:${url}`); }, Media: { Grid(e: any) { events.push(`media:${typeof e.state}`); } } };
	await dispatchClick(envelope(web('https://steamcommunity.com/example')));
	await dispatchClick(envelope({ call: 'Settings', args: ['Controller'] }));
	await dispatchClick(envelope(MEDIA));
	expect(events).toEqual(['nav:https://steamcommunity.com/example', 'nav:570:Settings:System', 'media:undefined']);
});

test("Steam's hardware update fallback opens Controller settings in the overlay", async () => {
	sc.Overlay.GetOverlayBrowserInfo = async () => [{ appID: 570 }];
	focusChanged(570);
	await dispatchClick(envelope({ call: 'Settings', args: ['Controller'] }));
	expect(events).toEqual(['nav:570:Settings:Controller']);
});

// Steam's URL executor serves the neutral and Millennium destinations on the desktop.
test('Steam URL calls run on the desktop while a game is focused', async () => {
	sc.Overlay.GetOverlayBrowserInfo = async () => [{ appID: 570 }];
	focusChanged(570);
	await dispatchClick(envelope(steamUrl('steam://millennium/settings/updates')));
	expect(events).toEqual(['url:steam://millennium/settings/updates', 'focus:main']);
});

for (const discovery of ['throws', 'missing', 'malformed', 'empty', 'other-game']) {
	test(`unknown surface refuses desktop replay and fallback when discovery is ${discovery}`, async () => {
		const click = envelope(app(570));
		capture(click);
		focusChanged(570);
		sc.Overlay.GetOverlayBrowserInfo = discovery === 'missing' ? undefined : async () => {
			if (discovery === 'throws') throw new Error('discovery failed');
			if (discovery === 'malformed') return {};
			return discovery === 'other-game' ? [{ appID: 730 }] : [];
		};
		await dispatchClick(click);
		expect(events).toEqual([]);
	});
}

test('failed discovery without a game signal still refuses desktop replay', async () => {
	const click = envelope();
	capture(click);
	sc.Overlay.GetOverlayBrowserInfo = async () => { throw new Error('discovery failed'); };
	await dispatchClick(click);
	expect(events).toEqual([]);
});

test('group chat preserves same-session exact replay', async () => {
	const click = { ...envelope(), focus: 'chat' as const };
	capture(click);
	await dispatchClick(click);
	expect(events).toEqual(['replay']);
});

test('a group-chat notification without its session callback remains inert', async () => {
	await dispatchClick({ ...envelope(), focus: 'chat' });
	expect(events).toEqual([]);
});

test('desktop focus waits for delayed window creation and navigation', async () => {
	Reflect.set(globalThis, 'g_PopupManager', popupManagerOf(new Map()));
	const activation = dispatchClick(envelope(app(570)));
	await flush();
	await advance(4500);
	expect(events).toEqual(['url:steam://open/main']);
	mainWindow();
	await advance(250);
	await activation;
	expect(events).toEqual(['url:steam://open/main', 'nav:0:App:570', 'focus:main']);
});

test('a recreated main window runs the call on its rebuilt navigator', async () => {
	Reflect.set(globalThis, 'g_PopupManager', popupManagerOf(new Map()));
	// The closed window's navigator still points at its old router.
	let current: any = { type: 'desktop', App(id: number) { events.push(`stale:App:${id}`); } };
	Reflect.set(globalThis, 'SteamUIStore', { WindowStore: { get MainWindowInstance() { return { Navigator: current }; } } });
	const activation = dispatchClick(envelope(app(570)));
	await flush();
	mainWindow();
	await advance(250);
	expect(events).toEqual(['url:steam://open/main']);
	current = { type: 'desktop', App(id: number) { events.push(`nav:0:App:${id}`); } };
	await advance(250);
	await activation;
	expect(events).toEqual(['url:steam://open/main', 'nav:0:App:570', 'focus:main']);
});

test('a window creation timeout neither navigates nor focuses', async () => {
	Reflect.set(globalThis, 'g_PopupManager', popupManagerOf(new Map()));
	const activation = dispatchClick(envelope(app(570)));
	await flush();
	await advance(6250);
	await activation;
	expect(events).toEqual(['url:steam://open/main']);
});

test('failed desktop action dispatch does not request focus', async () => {
	navigator = {};
	await dispatchClick(envelope(MEDIA));
	expect(events).toEqual([]);
});

// Each call reaches its own navigator method with the argument Steam's handler passes.
for (const [route, method, args] of [
	[MEDIA, 'Media.Grid', [{}]],
	[{ call: 'Media.Screenshot', args: ['123'] }, 'Media.Screenshot', [{ state: { id: '123' } }]],
	[{ call: 'Media.Clip', args: ['456'] }, 'Media.Clip', [{ state: { id: '456' } }]],
	[{ call: 'RequestPlaytimeDialog', args: ['manual'] }, 'RequestPlaytimeDialog', ['manual']],
] as [NavCall, string, unknown[]][]) {
	test(`${route.call} calls ${method} with Steam's arguments`, async () => {
		const record = (name: string) => (...got: unknown[]) => { events.push(`${name}:${JSON.stringify(got)}`); };
		navigator = {
			Media: { Grid: record('Media.Grid'), Screenshot: record('Media.Screenshot'), Clip: record('Media.Clip') },
			RequestPlaytimeDialog: record('RequestPlaytimeDialog'),
		};
		await dispatchClick(envelope(route));
		expect(events).toEqual([`${method}:${JSON.stringify(args)}`, 'focus:main']);
	});
}

for (const route of [MEDIA, chat('76561198000000000')]) {
	function dispatchResult(fn: () => Promise<void>) {
		navigator = { Media: { Grid: fn } };
		openChatDialog = fn;
		// A running but unfocused game exercises the explicit desktop chat call.
		sc.Overlay.GetOverlayBrowserInfo = async () => [{ appID: 570 }];
	}
	test(`desktop focus waits for ${route.call} dispatch completion`, async () => {
		let finish: () => void;
		dispatchResult(() => new Promise<void>((resolve) => { finish = resolve; }));
		const activation = dispatchClick(envelope(route));
		await flush();
		expect(events).toEqual([]);
		finish!();
		await activation;
		expect(events).toEqual(['focus:main']);
	});
	test(`a rejected ${route.call} does not request focus`, async () => {
		dispatchResult(() => Promise.reject(new Error('dispatch failed')));
		await dispatchClick(envelope(route));
		expect(events).toEqual([]);
	});
}

// GetOverlayInstanceWithFallback answers the main window for a missing overlay.
for (const overlay of ['missing', 'another game']) {
	test(`an in-game click with its overlay ${overlay} is refused, chat included`, async () => {
		sc.Overlay.GetOverlayBrowserInfo = async () => [{ appID: 570 }];
		focusChanged(570);
		const store = (globalThis as any).SteamUIStore.WindowStore;
		store.GetOverlayInstance = () => (overlay === 'missing' ? undefined : surface(730));
		await dispatchClick(envelope(web('https://steamcommunity.com/example')));
		await dispatchClick(envelope(chat('76561198000000000')));
		expect(events).toEqual([]);
	});
}

test('a visible main window without a navigator waits for it', async () => {
	let current: any;
	Reflect.set(globalThis, 'SteamUIStore', { WindowStore: { get MainWindowInstance() { return { Navigator: current }; } } });
	const activation = dispatchClick(envelope(app(570)));
	await flush();
	expect(events).toEqual([]);
	current = { type: 'desktop', App(id: number) { events.push(`nav:0:App:${id}`); } };
	await advance(250);
	await activation;
	expect(events).toEqual(['nav:0:App:570', 'focus:main']);
});

test('a recreated main window whose navigator is never rebuilt refuses the click', async () => {
	Reflect.set(globalThis, 'g_PopupManager', popupManagerOf(new Map()));
	const stale = { type: 'desktop', App(id: number) { events.push(`stale:App:${id}`); } };
	Reflect.set(globalThis, 'SteamUIStore', { WindowStore: { get MainWindowInstance() { return { Navigator: stale }; } } });
	const activation = dispatchClick(envelope(app(570)));
	await flush();
	mainWindow();
	await advance(250);
	await advance(6000);
	await activation;
	expect(events).toEqual(['url:steam://open/main']);
});

test('a closed main instance window with no popup reopens the main window', async () => {
	Reflect.set(globalThis, 'g_PopupManager', popupManagerOf(new Map()));
	const ui = Reflect.get(globalThis, 'SteamUIStore');
	Object.defineProperty(ui.WindowStore, 'MainWindowInstance', { get: () => ({ ...surface(0), BrowserWindow: { closed: true } }) });
	void dispatchClick(envelope(app(570)));
	await flush();
	expect(events[0]).toBe('url:steam://open/main');
});

test('the Big Picture main window counts as open', async () => {
	Reflect.set(globalThis, 'g_PopupManager', popupManagerOf(new Map([['bpm', {
		window: { name: 'SP BPM_uid0', SteamClient: { Window: { BringToFront() { events.push('raise'); } } } },
	}]])));
	await dispatchClick(envelope(app(570)));
	expect(events).toEqual(['raise', 'nav:0:App:570', 'focus:main']);
});

for (const failure of ['throws', 'rejects', 'missing']) {
	test(`desktop URL dispatch that ${failure} does not request focus`, async () => {
		sc.URL.ExecuteSteamURL = failure === 'missing' ? undefined : () => {
			if (failure === 'throws') throw new Error('navigation failed');
			return Promise.reject(new Error('navigation failed'));
		};
		await dispatchClick(envelope(steamUrl('steam://millennium/settings/updates')));
		expect(events).toEqual([]);
	});
}

test('desktop focus waits for URL dispatch completion', async () => {
	let finish: () => void;
	sc.URL.ExecuteSteamURL = () => new Promise<void>((resolve) => { finish = resolve; });
	const activation = dispatchClick(envelope(steamUrl('steam://millennium/settings/updates')));
	await flush();
	expect(events).toEqual([]);
	finish!();
	await activation;
	expect(events).toEqual(['focus:main']);
});

test('a refused URL dispatch does not request focus', async () => {
	sc.URL.ExecuteSteamURL = () => false;
	await dispatchClick(envelope(steamUrl('steam://millennium/settings/updates')));
	expect(events).toEqual([]);
});

function routedChatWindow() {
 const win = { closed: false, document: { title: 'chat window', visibilityState: 'visible' } };
 Reflect.set(globalThis, 'g_PopupManager', popupManagerOf(new Map([['chat', {m_popup:win}]])));
 Reflect.set(globalThis, 'g_FriendsUIApp', {ChatStore:{GetFriendChat:()=>({})},UIStore:{GetAppContainerForChat:()=>({m_window:win,BIsClosed:()=>false})}});
 return win;
}
test('desktop chat forwards its resolved target after replay', async () => {
 routedChatWindow(); const click={...envelope(chat('76561197960265770')),focus:'chat' as const}; capture(click); await dispatchClick(click); await flush();
 expect(events).toEqual(['replay','focus:chat']); expect(Buffer.from(focusTargets[0],'base64').toString()).toBe('chat window');
});
test('new chat focus waits for its registered container', async () => {
 const click={...envelope(chat('76561197960265770')),focus:'chat' as const}; capture(click); await dispatchClick(click); await flush(); expect(events).toEqual(['replay']);
 routedChatWindow(); await advance(100); expect(events).toEqual(['replay','focus:chat']);
});
test('unresolved chat target times out without raising another dialog', async () => {
 const click={...envelope(chat('76561197960265770')),focus:'chat' as const}; capture(click); await dispatchClick(click); await flush(); await advance(4000); expect(events).toEqual(['replay']); expect(intervals.size).toBe(0);
});

test('a newer chat focus supersedes an older unresolved conversation', async () => {
 const chats = new Map<number, any>();
 const popups = new Map<string, any>();
 Reflect.set(globalThis, 'g_PopupManager', popupManagerOf(popups));
 Reflect.set(globalThis, 'g_FriendsUIApp', {ChatStore:{GetFriendChat:(id:number)=>chats.get(id)},UIStore:{GetAppContainerForChat:(chat:any)=>chat.container}});
 function register(id:number, title:string) {
  const win={closed:false,document:{title,visibilityState:'visible'}};
  chats.set(id,{container:{m_window:win,BIsClosed:()=>false}}); popups.set(String(id),{m_popup:win});
 }
 const first={...envelope(chat('76561197960265770')),focus:'chat' as const}; capture(first); await dispatchClick(first); await flush();
 register(43,'newer chat'); const second={...envelope(chat('76561197960265771')),focus:'chat' as const}; capture(second); await dispatchClick(second); await flush();
 register(42,'older chat'); await advance(100);
 expect(focusTargets.map(value=>Buffer.from(value,'base64').toString())).toEqual(['newer chat']);
});

test('an overlay replay cancels an earlier pending desktop chat raise', async () => {
 const desktopChat={...envelope(chat('76561197960265770')),focus:'chat' as const}; capture(desktopChat); await dispatchClick(desktopChat); await flush();
 sc.Overlay.GetOverlayBrowserInfo=async()=>[{appID:570}]; focusChanged(570);
 const overlay=envelope(null,570); capture(overlay,'notificationtoasts_uid570-42_uid100570'); await dispatchClick(overlay); await flush();
 routedChatWindow(); await advance(100);
 expect(events).toEqual(['replay','replay']); expect(focusTargets).toEqual([]);
});
