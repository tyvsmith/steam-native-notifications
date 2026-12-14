import { gameHostFocus, type HostFocus } from './backend';
import type { NavCall } from './click';
import { dlog } from './log';

/**
 * The click surface and its window instance. A durable click runs the call
 * Steam's own toast handler makes on the navigator of the surface the click
 * lands on: window.SteamUIStore.WindowStore.GetOverlayInstanceWithFallback(
 * appid, 0) yields a game's overlay instance, or the main window's for appid
 * 0. No external steam:// URL reaches the overlay browser, so the overlay is
 * driven from THIS context (docs/steam-routing.md, "The overlay").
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

/** Steam's own test for its Big Picture navigators (`O9`). */
function isGamepadNavigator(nav: any): boolean {
	return nav?.type === 'gamepad' || nav?.type === 'gamepadoverlay';
}

/**
 * A surface's window instance: the main window for appid 0, else that game's
 * overlay. GetOverlayInstanceWithFallback answers the main window when the
 * overlay is gone, which would move an in-game click onto the desktop, so a
 * game asks for its overlay alone and must own it.
 */
export function surfaceInstance(appid: number): any {
	try {
		const store: any = Reflect.get(globalThis, 'SteamUIStore')?.WindowStore;
		if (appid === 0) return store?.MainWindowInstance ?? null;
		const instance = store?.GetOverlayInstance?.(appid, 0);
		return instance?.params?.browserInfo?.m_unAppID === appid ? instance : null;
	} catch {
		return null;
	}
}

type NavigatorCall = Exclude<NavCall, { call: 'ShowFriendChatDialog' | 'ExecuteSteamURL' }>;

/**
 * The navigator method a call names, bound to its arguments. Each entry is the
 * exact call a Steam toast handler makes; anything missing is null. Big
 * Picture's navigators differ in two places Steam handles itself: its
 * HardwareUpdate toast asks for "System" (`gMi`), and its Media.Grid reads
 * e.state unguarded, so the grid always receives an object.
 */
function navigatorMethod(nav: any, call: NavigatorCall): (() => unknown) | null {
	const fn = (owner: any, name: string, ...args: unknown[]) =>
		typeof owner?.[name] === 'function' ? () => owner[name](...args) : null;
	switch (call.call) {
		case 'App': return fn(nav, 'App', call.args[0]);
		case 'SteamWeb': return fn(nav, 'SteamWeb', call.args[0]);
		case 'Settings': return fn(nav, 'Settings', isGamepadNavigator(nav) ? 'System' : call.args[0]);
		case 'Media.Grid': return fn(nav?.Media, 'Grid', {});
		case 'Media.Screenshot': return fn(nav?.Media, 'Screenshot', { state: { id: call.args[0] } });
		case 'Media.Clip': return fn(nav?.Media, 'Clip', { state: { id: call.args[0] } });
		case 'RequestPlaytimeDialog': return fn(nav, 'RequestPlaytimeDialog', call.args[0]);
	}
}

/**
 * Run one call on a surface's navigator. Every refusal and throw is logged;
 * true only when Steam accepted the call without throwing.
 */
export async function runNavigatorCall(appid: number, call: NavigatorCall): Promise<boolean> {
	try {
		const instance = surfaceInstance(appid);
		if (!instance) {
			dlog(`navigator: ${call.call} refused: no ${appid === 0 ? 'main window' : 'overlay'} instance for appid=${appid}`);
			return false;
		}
		const nav = instance.Navigator;
		const method = navigatorMethod(nav, call);
		if (!method) {
			dlog(`navigator: ${call.call} unavailable on ${String(nav?.type ?? 'missing')} navigator`);
			return false;
		}
		dlog(`navigator: ${String(nav.type)}.${call.call} appid=${appid}`);
		return (await method()) !== false;
	} catch (e) {
		dlog(`navigator: ${call.call} failed: (enable verboseDiagnostics for details)`, () => `navigator: ${call.call} failed: ${(e as Error)?.message ?? e}`);
		return false;
	}
}

/**
 * Steam's toast chat call, jF.ShowFriendChatDialog(instance, steamid): outside
 * Big Picture it is FriendStore.GetFriend(account)?.OpenChatDialog(
 * instance.params.browserInfo). Big Picture opens the Quick Access menu
 * through a store the plugin cannot reach, so it is refused.
 */
export async function openChat(appid: number, steamid64: string): Promise<boolean> {
	try {
		const account = BigInt(steamid64) - 76561197960265728n;
		if (account <= 0n || account > 0xffffffffn) {
			dlog('navigator: chat refused: not an individual account');
			return false;
		}
		const instance = surfaceInstance(appid);
		if (!instance) {
			dlog(`navigator: chat refused: no ${appid === 0 ? 'main window' : 'overlay'} instance for appid=${appid}`);
			return false;
		}
		if (isGamepadNavigator(instance.Navigator)) {
			dlog('navigator: chat refused: Big Picture opens it in the Quick Access menu');
			return false;
		}
		const app: any = Reflect.get(globalThis, 'g_FriendsUIApp');
		const friend = app?.FriendStore?.GetFriend?.(Number(account));
		if (typeof friend?.OpenChatDialog !== 'function') {
			dlog('navigator: chat unavailable');
			return false;
		}
		dlog(`navigator: chat appid=${appid}`);
		// A blocked friend opens the profile instead and answers null.
		return (await friend.OpenChatDialog(instance.params?.browserInfo)) !== false;
	} catch (e) {
		dlog(`navigator: chat failed: (enable verboseDiagnostics for details)`, () => `navigator: chat failed: ${(e as Error)?.message ?? e}`);
		return false;
	}
}
