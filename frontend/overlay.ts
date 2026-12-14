import { findModuleExport } from 'millennium';
import { gameHostFocus, type HostFocus } from './backend';
import { dlog, safeJson } from './log';

/**
 * The in-game overlay's web-page door, verified live 2026-08-29 (a synthetic
 * request opened the overlay browser on the gifts page in Helldivers 2).
 *
 * No external steam:// URL reaches the overlay browser: the documented
 * steam://overlay command is gone from current binaries, and an externally
 * invoked steam://openexternalforpid never reaches its JS handler -- the
 * client raises its main window over the game instead. The overlay is driven
 * from THIS context: one store registers
 * SteamClient.Overlay.RegisterForActivateOverlayRequests and its
 * OnGameOverlayActivateRequested routes web-page requests into the overlay
 * navigator (RouteNavigateToSteamWeb -> GetInstanceForAppID(...).
 * NavigateToSteamWeb). The request shape below is the one the bundle's own
 * steam://openexternalforpid parser builds.
 */
let overlayStore: any;

/**
 * Live game-focus state, from the client's own signal. Steam places toasts by
 * focus too, but its placement can lag on this compositor (observed: an
 * overlay-context toast while the game was backgrounded), so the click bridge
 * re-checks focus at CLICK time instead of trusting the notify-time context.
 */
/** undefined precedes the first focus event; null marks an invalid event. */
let focusedOverlayAppId: number | null | undefined;

export function trackOverlayFocus(): void {
	focusedOverlayAppId = undefined;
	try {
		const sc: any = Reflect.get(globalThis, 'SteamClient');
		sc?.System?.UI?.RegisterForOverlayGameWindowFocusChanged?.((appid: unknown) => {
			// Steam app IDs are uint32; coercion could turn a failed signal into desktop.
			focusedOverlayAppId = typeof appid === 'number' && Number.isInteger(appid) && appid >= 0 && appid <= 0xffffffff
				? appid : null;
		});
	} catch (e) {
		dlog(`overlay focus tracking failed: (enable verboseDiagnostics for details)`, () => `overlay focus tracking failed: ${(e as Error)?.message ?? e}`);
	}
}

export function findOverlayStore(): any {
	if (overlayStore) return overlayStore;
	try {
		overlayStore = findModuleExport((e: any) => {
			try {
				return (
					typeof e?.OnGameOverlayActivateRequested === 'function' &&
					typeof e?.OnSteamURLOpenExternalForPID === 'function'
				);
			} catch {
				return false;
			}
		});
	} catch (e) {
		dlog(`overlay store lookup failed: (enable verboseDiagnostics for details)`, () => `overlay store lookup failed: ${(e as Error)?.message ?? e}`);
	}
	return overlayStore;
}

/**
 * Resolve the click surface from overlay instances and the live focus signal.
 * Missing, malformed, or contradictory discovery is unknown, never desktop.
 * An empty instance list confirms desktop even before the first focus event.
 */
export async function currentClickSurface(): Promise<{ runningAppId: number | null; focusedAppId: number } | null> {
	try {
		const sc: any = Reflect.get(globalThis, 'SteamClient');
		const info = await sc?.Overlay?.GetOverlayBrowserInfo?.();
		if (!Array.isArray(info)) return null;
		const appids = info.map((entry: any) => Number(entry?.appID));
		if (appids.some((appid) => !Number.isSafeInteger(appid) || appid <= 0)) return null;
		const focused = focusedOverlayAppId;
		if (focused === null) return null;
		if (focused !== undefined && focused > 0) {
			if (!appids.includes(focused)) return null;
			// Nested Gamescope can retain inner game focus after its host loses
			// focus. Only a positively identified host may override Steam.
			let host: HostFocus = 'unknown';
			try {
				host = await gameHostFocus(focused);
			} catch { /* An unavailable host probe leaves Steam's selection intact. */ }
			// Even a rejected probe can outlive the focus state it queried.
			if (focusedOverlayAppId !== focused) return null;
			dlog(`focus-host: appid=${focused} result=${host}`);
			return { runningAppId: focused, focusedAppId: host === 'desktop' ? 0 : focused };
		}
		if (appids.length === 0) return { runningAppId: null, focusedAppId: 0 };
		return focused === 0 ? { runningAppId: appids[0], focusedAppId: 0 } : null;
	} catch {
		return null;
	}
}

async function sendOverlayRequest(appid: number, bWebPage: boolean, strDialog: string, steamidTarget: string = '0'): Promise<boolean> {
	const store = findOverlayStore();
	if (!store) return false;
	const request = {
		unRequestingAppID: appid,
		appid,
		bWebPage,
		strDialog,
		eWebPageMode: 0 /* Default: non-modal, RouteNavigateToSteamWeb */,
		steamidTarget,
		eFlag: 0 /* OverlayToStoreFlag_None */,
		strConnectString: '',
	};
	dlog(`overlay: open appid=${appid}`, () => `overlay: open appid=${appid} ${safeJson(strDialog)} target=${steamidTarget}`);
	return (await store.OnGameOverlayActivateRequested(request)) !== false;
}

/**
 * Open a 1:1 chat in the game's overlay -- the ingestion's "chat" case, i.e.
 * the SDK's ActivateGameOverlayToUser("chat", steamid). Needed because an
 * external steam://friends/message URL lets the client pick the surface, and
 * it picks the overlay whenever a game is running, focused or not.
 */
export function openChatInOverlay(appid: number, steamid64: string): Promise<boolean> {
	return sendOverlayRequest(appid, false, 'chat', steamid64);
}

/**
 * Open a 1:1 chat on the DESKTOP explicitly: the same ingestion case with
 * appid 0, whose GetInstanceForAppID resolves the desktop instance. Used when
 * a game is running but unfocused -- the external friends/message URL would
 * open the overlay chat invisibly.
 *
 * Steam's December 2026 client stopped exporting the overlay store, so when it
 * is unreachable the friends UI opens the chat in the desktop browser context,
 * the {m_unPID: 0, m_nBrowserID: -1} Steam restores when an overlay closes.
 */
export async function openChatOnDesktop(steamid64: string): Promise<boolean> {
	if (findOverlayStore()) return sendOverlayRequest(0, false, 'chat', steamid64);
	try {
		const account = BigInt(steamid64) - 76561197960265728n;
		const app: any = Reflect.get(globalThis, 'g_FriendsUIApp');
		if (account <= 0n || account > 0xffffffffn || typeof app?.ShowFriendChatDialog !== 'function') {
			dlog('click-bridge: desktop chat unavailable');
			return false;
		}
		dlog('click-bridge: desktop chat via friends UI');
		app.ShowFriendChatDialog({ m_unPID: 0, m_nBrowserID: -1 }, Number(account));
		return true;
	} catch (e) {
		dlog(`click-bridge: desktop chat failed: (enable verboseDiagnostics for details)`, () => `click-bridge: desktop chat failed: ${(e as Error)?.message ?? e}`);
		return false;
	}
}

/** Open a web page in the running game's overlay browser. */
export function openInOverlay(appid: number, url: string): Promise<boolean> {
	return sendOverlayRequest(appid, true, url);
}

/**
 * Open one of the handler's named dialogs in the overlay -- the SDK's
 * ActivateGameOverlay vocabulary ("settings", "friends", "community",
 * "requestplaytime", ...). Note "settings" is hard-wired to
 * Settings("System") in the handler, which is exactly where a SystemUpdate
 * click goes.
 */
export function openDialogInOverlay(appid: number, dialog: string): Promise<boolean> {
	return sendOverlayRequest(appid, false, dialog);
}

/**
 * Run one door on a surface's navigator: the desktop one (appid 0) acts in
 * the main window, an overlay one in that game's overlay. A missing method
 * or a throw is logged once under `label` and answers false.
 */
const MISSING = Symbol('missing navigator method');

async function withNavigator(appid: number, label: string, fn: (nav: any) => unknown): Promise<boolean> {
	const store = findOverlayStore();
	if (!store) return false;
	try {
		const result = fn(store.GetNavigator({ unRequestingAppID: appid }));
		if (result === MISSING) {
			dlog(`overlay: navigator has no ${label}`);
			return false;
		}
		return (await result) !== false;
	} catch (e) {
		dlog(`overlay: ${label} failed: (enable verboseDiagnostics for details)`, () => `overlay: ${label} failed: ${(e as Error)?.message ?? e}`);
		return false;
	}
}

/**
 * The playtime request dialog, the way Steam's own toast click opens it:
 * navigator.RequestPlaytimeDialog("manual"). Each surface's navigator does
 * the right thing -- the desktop one shows the main-window dialog, the
 * overlay one routes through the activate-overlay request list.
 */
export function openPlaytimeDialog(appid: number): Promise<boolean> {
	return withNavigator(appid, 'RequestPlaytimeDialog', (nav) => {
		if (typeof nav?.RequestPlaytimeDialog !== 'function') return MISSING;
		dlog(`overlay: playtime dialog appid=${appid}`);
		return nav.RequestPlaytimeDialog('manual');
	});
}

/**
 * One specific screenshot, the way Steam's own in-game screenshot toast click
 * opens it: nav.Media.Screenshot({state:{id}}) with the notification's
 * screenshot_handle as the id.
 */
export function openScreenshotInOverlay(appid: number, id: string): Promise<boolean> {
	return withNavigator(appid, 'Media.Screenshot', (nav) => {
		if (typeof nav?.Media?.Screenshot !== 'function') return MISSING;
		dlog(`overlay: screenshot appid=${appid}`, () => `overlay: screenshot appid=${appid} id=${id}`);
		return nav.Media.Screenshot({ state: { id } });
	});
}

/** One specific clip, as Steam's recording toast click does: nav.Media.Clip({state:{id}}). */
export function openClipInOverlay(appid: number, id: string): Promise<boolean> {
	return withNavigator(appid, 'Media.Clip', (nav) => {
		if (typeof nav?.Media?.Clip !== 'function') return MISSING;
		dlog(`overlay: clip appid=${appid}`, () => `overlay: clip appid=${appid} id=${id}`);
		return nav.Media.Clip({ state: { id } });
	});
}

/**
 * The Recordings & Screenshots grid. The activate-overlay ingestion has no
 * media case; Steam's own in-game screenshot toast click navigates its
 * overlay context to the media grid through this navigator.
 */
export function openMediaInOverlay(appid: number): Promise<boolean> {
	return withNavigator(appid, 'Media.Grid', (nav) => {
		if (typeof nav?.Media?.Grid !== 'function') return MISSING;
		dlog(`overlay: media appid=${appid}`);
		return nav.Media.Grid();
	});
}
