import { gameHostFocus, type HostFocus } from './backend';
import type { NavCall } from './click';
import { dlog } from './log';

/**
 * The click surface and its window instance. A durable click runs the call
 * Steam's own toast handler makes on the navigator of the surface the click
 * lands on: window.SteamUIStore.WindowStore.GetOverlayInstance(appid, pid)
 * yields a game's overlay instance, the main window's MainWindowInstance for
 * appid 0. No external steam:// URL reaches the overlay browser, so the overlay is
 * driven from THIS context (docs/steam-routing.md, "The overlay").
 */

/**
 * Live game-focus state, from the client's own signal. Steam places toasts by
 * focus too, but its placement can lag on this compositor (observed: an
 * overlay-context toast while the game was backgrounded), so the click bridge
 * re-checks focus at CLICK time instead of trusting the notify-time context.
 */
/**
 * The focused overlay as Steam records it (OnOverlayGameWindowFocusChanged(e,t)
 * keeps m_unFocusedOverlayAppID and m_unFocusedOverlayPID). The PID tells a
 * relaunched game, or a second overlay of one app, from the one a toast saw.
 * undefined precedes the first focus event; null marks an invalid event.
 */
interface FocusedOverlay { appid: number; pid: number }
let focusedOverlay: FocusedOverlay | null | undefined;

/** Steam app IDs and PIDs are uint32; coercion could turn a failed signal into desktop. */
function uint32(value: unknown): value is number {
	return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 0xffffffff;
}

export function trackOverlayFocus(): void {
	focusedOverlay = undefined;
	try {
		const sc: any = Reflect.get(globalThis, 'SteamClient');
		sc?.System?.UI?.RegisterForOverlayGameWindowFocusChanged?.((appid: unknown, pid: unknown) => {
			focusedOverlay = uint32(appid) && uint32(pid) && (appid === 0 || pid > 0) ? { appid, pid } : null;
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
export interface ClickSurface {
	runningAppId: number | null;
	/** 0 for the desktop, else the focused overlay's appid. */
	focusedAppId: number;
	/** The focused overlay's process; 0 on the desktop. */
	focusedPid: number;
}

export async function currentClickSurface(): Promise<ClickSurface | null> {
	try {
		const sc: any = Reflect.get(globalThis, 'SteamClient');
		const info = await sc?.Overlay?.GetOverlayBrowserInfo?.();
		if (!Array.isArray(info)) return null;
		const appids = info.map((entry: any) => Number(entry?.appID));
		if (appids.some((appid) => !Number.isSafeInteger(appid) || appid <= 0)) return null;
		const state = focusedOverlay;
		if (state === null) return null;
		if (state && state.appid > 0) {
			const focused = state.appid;
			if (!appids.includes(focused)) return null;
			// Nested Gamescope can retain inner game focus after its host loses
			// focus. Only a positively identified host may override Steam.
			let host: HostFocus = 'unknown';
			try {
				host = await gameHostFocus(focused);
			} catch { /* An unavailable host probe leaves Steam's selection intact. */ }
			// Even a rejected probe can outlive the focus state it queried.
			if (focusedOverlay?.appid !== focused || focusedOverlay.pid !== state.pid) return null;
			dlog(`focus-host: appid=${focused} result=${host}`);
			return host === 'desktop'
				? { runningAppId: focused, focusedAppId: 0, focusedPid: 0 }
				: { runningAppId: focused, focusedAppId: focused, focusedPid: state.pid };
		}
		if (appids.length === 0) return { runningAppId: null, focusedAppId: 0, focusedPid: 0 };
		return state?.appid === 0 ? { runningAppId: appids[0], focusedAppId: 0, focusedPid: 0 } : null;
	} catch {
		return null;
	}
}

/** Steam's own test for its Big Picture navigators (`O9`). */
function isGamepadNavigator(nav: any): boolean {
	return nav?.type === 'gamepad' || nav?.type === 'gamepadoverlay';
}

/**
 * A surface's window instance: the main window for appid 0, else the overlay
 * of that game process. GetOverlayInstanceWithFallback answers the main window
 * when the overlay is gone, which would move an in-game click onto the
 * desktop, so a game asks for its overlay alone, as Steam's own focus test
 * does (GetOverlayInstance(GetFocusedOverlayAppID(), GetFocusedOverlayPID())).
 * PID 0 would match any overlay of the app, so a game surface needs its PID.
 */
export function surfaceInstance(appid: number, pid = 0): any {
	try {
		const store: any = Reflect.get(globalThis, 'SteamUIStore')?.WindowStore;
		if (appid === 0) return store?.MainWindowInstance ?? null;
		if (!(pid > 0)) return null;
		const instance = store?.GetOverlayInstance?.(appid, pid);
		const info = instance?.params?.browserInfo;
		return info?.m_unAppID === appid && info?.m_unPID === pid ? instance : null;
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
export async function runNavigatorCall(appid: number, pid: number, call: NavigatorCall): Promise<boolean> {
	try {
		const instance = surfaceInstance(appid, pid);
		if (!instance) {
			dlog(`navigator: ${call.call} refused: no ${appid === 0 ? 'main window' : 'overlay'} instance for appid=${appid}${appid === 0 ? '' : ` pid=${pid}`}`);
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
export async function openChat(appid: number, pid: number, steamid64: string): Promise<boolean> {
	try {
		const account = BigInt(steamid64) - 76561197960265728n;
		if (account <= 0n || account > 0xffffffffn) {
			dlog('navigator: chat refused: not an individual account');
			return false;
		}
		const instance = surfaceInstance(appid, pid);
		if (!instance) {
			dlog(`navigator: chat refused: no ${appid === 0 ? 'main window' : 'overlay'} instance for appid=${appid}${appid === 0 ? '' : ` pid=${pid}`}`);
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
