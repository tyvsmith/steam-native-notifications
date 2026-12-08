import { ffi } from 'millennium';

/**
 * The Lua backend's ffi surface (backend/main.lua), one typed function per
 * method. Arguments are positional: they land on the Lua parameters in order.
 * Millennium 3.5+ resolves a Lua string return as the plain string, so each
 * answer is decoded here once and callers never see the wire.
 *
 * Every call stays a direct `ffi(...)` call: Starlight injects the plugin
 * identity only into direct SDK calls, never into a function reference
 * (tools/millennium-diagnostics.test.ts pins this).
 */

export type NotifyResult = 'ok' | 'unavailable' | 'unsupported';
export type HostFocus = 'game' | 'desktop' | 'unknown';
export type BackendPlatform = 'windows' | 'linux' | 'macos' | 'unknown';

function oneOf<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
	return allowed.includes(value as T) ? (value as T) : fallback;
}

/**
 * Hand one notification to the platform helper. "ok" means the helper was
 * launched, not that a banner was displayed; anything else keeps Steam's toast.
 * `url` is the full canonical Steam URL or empty for an inert toast;
 * `suppressPopup` requests Windows history-only delivery.
 */
export async function notify(title: string, body: string, image: string, url: string, suppressPopup: boolean): Promise<NotifyResult> {
	const result = await ffi<[string, string, string, string, string], string>('Notify')(title, body, image, url, String(suppressPopup));
	return oneOf<NotifyResult>(result, ['ok', 'unavailable', 'unsupported'], 'unavailable');
}

/** The signed-in user's steamid64 from loginusers.vdf, or null. */
export async function identity(): Promise<string | null> {
	const raw = await ffi<[], string>('Identity')();
	try {
		const id = JSON.parse(raw)?.steamid64;
		return typeof id === 'string' ? id : null;
	} catch {
		return null;
	}
}

export async function platform(): Promise<BackendPlatform> {
	return oneOf<BackendPlatform>(await ffi<[], string>('Platform')(), ['windows', 'linux', 'macos'], 'unknown');
}

export async function log(line: string): Promise<void> {
	await ffi<[string], string>('Log')(line);
}

/** Whether a nested game's host window has OS focus; blocks the backend briefly. */
export async function gameHostFocus(appid: number): Promise<HostFocus> {
	return oneOf<HostFocus>(await ffi<[number], string>('GameHostFocus')(appid), ['game', 'desktop'], 'unknown');
}

/** Windows only: the one-shot foreground pulse after a click dispatched. */
export async function focusSteam(kind: 'chat' | 'main', target: string): Promise<void> {
	await ffi<[string, string], string>('FocusSteam')(kind, target);
}

/** Answer a pushed control request (millennium-diagnostics.ts). */
export function reportDiagnostic(kind: 'status' | 'command', payload: string): Promise<string> {
	return ffi<[string, string], string>('ReportDiagnostic')(kind, payload);
}
