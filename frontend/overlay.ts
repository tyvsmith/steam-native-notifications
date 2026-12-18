import { gameHostFocus, type HostFocus } from './backend';
import { dlog } from './log';

/**
 * The click surface: the focused overlay, or the desktop. Exact replay runs a
 * stashed handler only on the surface it was captured on; every other click
 * goes to the desktop (docs/steam-routing.md, "The overlay").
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
