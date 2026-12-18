import { afterEach, beforeEach, expect, mock, spyOn, test } from 'bun:test';
import type { ClickEnvelope } from '../frontend/click';

// Steam's popup manager: GetPopups(){return this.m_mapPopups.values()}.
function popupManagerOf(m_mapPopups: Map<string, any>) {
	return { m_mapPopups, GetPopups: () => m_mapPopups.values() };
}

// Keep replay, surface discovery, and dispatch real; replace only the host APIs.
const events: string[] = [];
const focusTargets: string[] = [];
let hostFocus: string | Promise<string> = 'unknown';
// A game's overlay process; Steam passes it with the appid on every focus change.
const pidOf = (appid: number) => (appid === 0 ? 0 : 100000 + appid);

const chat = (steamid: string) => `steam://friends/message/${steamid}`;
const web = (url: string) => `steam://openurl/${url}`;
const app = (appid: number) => `steam://nav/games/details/${appid}`;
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

// Steam's desktop chat: FriendStore.GetFriend(account).OpenChatDialog(main window browserInfo).
// steam://friends/message would follow the overlay's default popup context instead.
function desktopChat() {
	Reflect.set(globalThis, 'SteamUIStore', { WindowStore: { MainWindowInstance: { params: { browserInfo: { m_unPID: 0 } } } } });
	Reflect.set(globalThis, 'g_FriendsUIApp', { FriendStore: { GetFriend: (account: number) => ({
		OpenChatDialog(info: any) { events.push(`chat:${account}:pid${info.m_unPID}`); },
	}) } });
}
const openedChat = (steamid: string) => `chat:${BigInt(steamid) - 76561197960265728n}:pid0`;

function envelope(fallback: string | null = null, captureAppId = 0): ClickEnvelope {
	return { v: 1 as const, token: (++nextToken).toString(16).padStart(32, '0'), captureAppId, fallback, focus: 'main' as const };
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
	Reflect.set(globalThis, 'SteamUIStore', undefined);
	Reflect.set(globalThis, 'g_FriendsUIApp', undefined);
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
		desktopChat();
		const click = { ...envelope(chat('76561197982882208')), focus: 'chat' as const };
		void dispatchClick(click);
		await flush();
		expect(events).toEqual([openedChat('76561197982882208')]);
	});
}

// The URL would follow the overlay's popup context: unavailable desktop chat refuses instead.
for (const [name, setup] of [
	['no main window browserInfo', () => { desktopChat(); Reflect.set(globalThis, 'SteamUIStore', { WindowStore: { MainWindowInstance: { params: {} } } }); }],
	['a blocked friend', () => { desktopChat(); Reflect.set(globalThis, 'g_FriendsUIApp', { FriendStore: { GetFriend: () => ({ OpenChatDialog: () => false }) } }); }],
] as const) {
	test(`chat fallback with ${name} opens nothing else`, async () => {
		sc.Overlay.GetOverlayBrowserInfo = async () => [{ appID: 570 }];
		setup();
		await dispatchClick({ ...envelope(chat('76561197982882208')), focus: 'chat' });
		await flush();
		expect(events).toEqual([]);
	});
}

test('a backgrounded Gamescope host overrides stale Steam focus before replay', async () => {
	sc.Overlay.GetOverlayBrowserInfo = async () => [{ appID: 570 }];
	focusChanged(570);
	hostFocus = 'desktop';
	desktopChat();
	const click = envelope(chat('76561198018634384'), 570);
	capture(click, 'notificationtoasts_uid570-10000_uid100570');
	await dispatchClick(click);
	expect(events).toEqual([openedChat('76561198018634384'), 'focus:main']);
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
		const click = envelope(chat('76561198018634384'), 570);
		capture(click, 'notificationtoasts_uid570-10000_uid100570');
		await dispatchClick(click);
		expect(events).toEqual(['replay']);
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
	expect(events).toEqual(['url:steam://openurl/https://steamcommunity.com/example', 'focus:main']);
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
test('a handler from an earlier game process is refused; the fallback opens on the desktop', async () => {
	const click = envelope(web('https://steamcommunity.com/example'), 570);
	capture(click, 'notificationtoasts_uid570-10001_uid1001');
	sc.Overlay.GetOverlayBrowserInfo = async () => [{ appID: 570 }];
	focusChanged(570, 2002);
	await dispatchClick(click);
	expect(events).toEqual(['url:steam://openurl/https://steamcommunity.com/example', 'focus:main']);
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
	desktopChat();
	await dispatchClick(click);
	expect(events).toEqual([openedChat('76561198000000000'), 'focus:main']);
});

test('a tampered envelope cannot move a game callback onto desktop', async () => {
	const click = envelope(app(570), 570);
	capture(click, 'notificationtoasts_uid570-10001_uid100570');
	await dispatchClick({ ...click, captureAppId: 0 });
	expect(events).toEqual(['url:steam://nav/games/details/570', 'focus:main']);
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
	const click = envelope(null, 570);
	capture(click, 'notificationtoasts_uid570-10001_uid100570');
	await dispatchClick(click);
	expect(events).toEqual(['replay']);
});

test('an in-game fallback runs on the desktop', async () => {
	sc.Overlay.GetOverlayBrowserInfo = async () => [{ appID: 570 }];
	focusChanged(570);
	await dispatchClick(envelope('steam://settings/controller'));
	expect(events).toEqual(['url:steam://settings/controller', 'focus:main']);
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
	expect(events).toEqual(['url:steam://open/main', 'url:steam://nav/games/details/570', 'focus:main']);
});

test('a window creation timeout neither navigates nor focuses', async () => {
	Reflect.set(globalThis, 'g_PopupManager', popupManagerOf(new Map()));
	const activation = dispatchClick(envelope(app(570)));
	await flush();
	await advance(6250);
	await activation;
	expect(events).toEqual(['url:steam://open/main']);
});

test('a closed main instance window with no popup reopens the main window', async () => {
	Reflect.set(globalThis, 'g_PopupManager', popupManagerOf(new Map()));
	Reflect.set(globalThis, 'SteamUIStore', { WindowStore: { MainWindowInstance: { BrowserWindow: { closed: true } } } });
	void dispatchClick(envelope(app(570)));
	await flush();
	expect(events[0]).toBe('url:steam://open/main');
});

test('the Big Picture main window counts as open', async () => {
	Reflect.set(globalThis, 'g_PopupManager', popupManagerOf(new Map([['bpm', {
		window: { name: 'SP BPM_uid0', SteamClient: { Window: { BringToFront() { events.push('raise'); } } } },
	}]])));
	await dispatchClick(envelope(app(570)));
	expect(events).toEqual(['raise', 'url:steam://nav/games/details/570', 'focus:main']);
});

for (const failure of ['throws', 'rejects', 'missing']) {
	test(`desktop URL dispatch that ${failure} does not request focus`, async () => {
		sc.URL.ExecuteSteamURL = failure === 'missing' ? undefined : () => {
			if (failure === 'throws') throw new Error('navigation failed');
			return Promise.reject(new Error('navigation failed'));
		};
		await dispatchClick(envelope('steam://millennium/settings/updates'));
		expect(events).toEqual([]);
	});
}

test('desktop focus waits for URL dispatch completion', async () => {
	let finish: () => void;
	sc.URL.ExecuteSteamURL = () => new Promise<void>((resolve) => { finish = resolve; });
	const activation = dispatchClick(envelope('steam://millennium/settings/updates'));
	await flush();
	expect(events).toEqual([]);
	finish!();
	await activation;
	expect(events).toEqual(['focus:main']);
});

test('a refused URL dispatch does not request focus', async () => {
	sc.URL.ExecuteSteamURL = () => false;
	await dispatchClick(envelope('steam://millennium/settings/updates'));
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
 const chatClick={...envelope(chat('76561197960265770')),focus:'chat' as const}; capture(chatClick); await dispatchClick(chatClick); await flush();
 sc.Overlay.GetOverlayBrowserInfo=async()=>[{appID:570}]; focusChanged(570);
 const overlay=envelope(null,570); capture(overlay,'notificationtoasts_uid570-42_uid100570'); await dispatchClick(overlay); await flush();
 routedChatWindow(); await advance(100);
 expect(events).toEqual(['replay','replay']); expect(focusTargets).toEqual([]);
});
