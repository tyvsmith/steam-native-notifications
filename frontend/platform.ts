import type { Platform } from './settings-schema';

/** CEF reports the host OS the way Chromium does: "Linux x86_64", "Win32", "MacIntel". */
export function platformFrom(value: unknown): Platform {
	if (typeof value !== 'string') return 'unknown';
	if (value.startsWith('Win')) return 'windows';
	if (value.startsWith('Linux')) return 'linux';
	if (value.startsWith('Mac')) return 'macos';
	return 'unknown';
}

/** The host OS, known synchronously inside Steam's CEF. */
export function currentPlatform(): Platform {
	try {
		return platformFrom(globalThis.navigator?.platform);
	} catch {
		return 'unknown';
	}
}
