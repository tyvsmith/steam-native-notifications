import { gameHostFocus, type HostFocus } from './backend';
import { dlog, safeJson } from './log';

/**
 * The in-game overlay's doors, verified live 2026-08-29 (a synthetic request
 * opened the overlay browser on the gifts page in Helldivers 2).
 *
 * No external steam:// URL reaches the overlay browser: the documented
 * steam://overlay command is gone from current binaries, and an externally
 * invoked steam://openexternalforpid never reaches its JS handler -- the
 * client raises its main window over the game instead. The overlay is driven
 * from THIS context. Steam's activate-overlay store
 * (SteamClient.Overlay.RegisterForActivateOverlayRequests) is a thin layer
 * over window.SteamUIStore, and since the December 2026 client it is no
 * longer a module export, so these doors repeat its calls on SteamUIStore.
 */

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

const MISSING = Symbol('missing Steam method');

/**
 * Run one door on a surface's window instance, the way the activate-overlay
 * store does: WindowStore.GetOverlayInstanceWithFallback(appid, 0), where
 * appid 0 (or a game without an overlay) falls back to the main window.
 * `gated` applies the store's own refusal outside desktop (7) and Big
 * Picture (4) UI modes. Every refusal and throw is logged under `label`.
 */
async function withInstance(
	appid: number,
	label: string,
	gated: boolean,
	fn: (instance: any, uiMode: unknown) => unknown,
): Promise<boolean> {
	try {
		const ui: any = Reflect.get(globalThis, 'SteamUIStore');
		if (typeof ui?.WindowStore?.GetOverlayInstanceWithFallback !== 'function') {
			dlog(`overlay: ${label} refused: SteamUIStore unavailable`);
			return false;
		}
		const uiMode: unknown = ui.MainInstanceUIMode;
		if (gated && uiMode !== 7 && uiMode !== 4) {
			dlog(`overlay: ${label} refused: ui mode ${safeJson(uiMode)}`);
			return false;
		}
		const instance = ui.WindowStore.GetOverlayInstanceWithFallback(appid, 0);
		if (!instance) {
			dlog(`overlay: ${label} refused: no window instance for appid=${appid}`);
			return false;
		}
		const result = fn(instance, uiMode);
		if (result === MISSING) {
			dlog(`overlay: ${label} unavailable`);
			return false;
		}
		return (await result) !== false;
	} catch (e) {
		dlog(`overlay: ${label} failed: (enable verboseDiagnostics for details)`, () => `overlay: ${label} failed: ${(e as Error)?.message ?? e}`);
		return false;
	}
}

/** Steam's own test for its Big Picture navigators. */
function isGamepadNavigator(nav: any): boolean {
	return nav?.type === 'gamepad' || nav?.type === 'gamepadoverlay';
}

/**
 * The store's "chat" case: jF.ShowFriendChatDialog(instance, steamid), which
 * outside Big Picture is FriendStore.GetFriend(account)?.OpenChatDialog(
 * instance.params.browserInfo). Big Picture opens the Quick Access menu
 * through a store the plugin cannot reach, so it is refused.
 */
function openChat(appid: number, steamid64: string): Promise<boolean> {
	return withInstance(appid, 'chat', true, (instance) => {
		const account = BigInt(steamid64) - 76561197960265728n;
		if (account <= 0n || account > 0xffffffffn) {
			dlog('overlay: chat refused: not an individual account');
			return false;
		}
		if (isGamepadNavigator(instance.Navigator)) {
			dlog('overlay: chat refused: Big Picture opens it in the Quick Access menu');
			return false;
		}
		const app: any = Reflect.get(globalThis, 'g_FriendsUIApp');
		const friend = app?.FriendStore?.GetFriend?.(Number(account));
		if (typeof friend?.OpenChatDialog !== 'function') return MISSING;
		dlog(`overlay: chat appid=${appid}`);
		// A blocked friend opens the profile instead and answers null.
		return friend.OpenChatDialog(instance.params.browserInfo);
	});
}

/**
 * Open a 1:1 chat in the game's overlay -- the ingestion's "chat" case, i.e.
 * the SDK's ActivateGameOverlayToUser("chat", steamid). Needed because an
 * external steam://friends/message URL lets the client pick the surface, and
 * it picks the overlay whenever a game is running, focused or not.
 */
export function openChatInOverlay(appid: number, steamid64: string): Promise<boolean> {
	return openChat(appid, steamid64);
}

/**
 * Open a 1:1 chat on the DESKTOP explicitly: the same case with appid 0,
 * which resolves the main window instance. Used when a game is running but
 * unfocused -- the external friends/message URL would open the overlay chat
 * invisibly.
 */
export function openChatOnDesktop(steamid64: string): Promise<boolean> {
	return openChat(0, steamid64);
}

/**
 * Open a web page in the running game's overlay browser: the store's
 * AddWebPageRequest for a non-modal page, RouteNavigateToSteamWeb ->
 * instance.NavigateToSteamWeb(url). Big Picture would queue it on the store's
 * private list; there Steam's own toasts call Navigator.SteamWeb instead.
 */
export function openInOverlay(appid: number, url: string): Promise<boolean> {
	return withInstance(appid, 'web page', true, (instance, uiMode) => {
		const target = uiMode === 4 ? instance.Navigator : instance;
		const method = uiMode === 4 ? 'SteamWeb' : 'NavigateToSteamWeb';
		if (typeof target?.[method] !== 'function') return MISSING;
		dlog(`overlay: open appid=${appid}`, () => `overlay: open appid=${appid} ${safeJson(url)}`);
		return target[method](url);
	});
}

/**
 * A settings page on the surface's navigator. Steam's HardwareUpdate toast
 * opens Controller outside Big Picture and System inside it.
 */
export function openSettingsInOverlay(appid: number, page: 'System' | 'Controller'): Promise<boolean> {
	return withInstance(appid, 'Settings', true, (instance) => {
		const nav = instance.Navigator;
		if (typeof nav?.Settings !== 'function') return MISSING;
		const target = isGamepadNavigator(nav) ? 'System' : page;
		dlog(`overlay: settings appid=${appid} page=${target}`);
		return nav.Settings(target);
	});
}

/**
 * Run one door on a surface's navigator: the desktop one (appid 0) acts in
 * the main window, an overlay one in that game's overlay. Steam calls these
 * directly from its toasts, without the activate-overlay UI-mode gate.
 */
function withNavigator(appid: number, label: string, fn: (nav: any) => unknown): Promise<boolean> {
	return withInstance(appid, label, false, (instance) => fn(instance.Navigator));
}

/**
 * The playtime request dialog, the way Steam's own toast click opens it:
 * navigator.RequestPlaytimeDialog("manual"). Each surface's navigator does
 * the right thing -- the desktop one shows the main-window dialog, the
 * overlay one queues a modal "requestplaytime" on the activate-overlay
 * store's private dialog list (AddWebPageRequest), which nothing else reaches.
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
		// Big Picture's Grid reads e.state without a guard.
		return nav.Media.Grid({});
	});
}
