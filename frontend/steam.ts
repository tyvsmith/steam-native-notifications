/**
 * Steam's popup manager: not public API, but what the shipping
 * kitsune-notifications plugin uses to find the same windows. Every lookup
 * here answers "absent" rather than throwing when Valve moves it.
 */
export interface Registration {
	Unregister(): void;
}

export interface SteamPopup {
	window?: (Window & typeof globalThis) | null;
	m_popup?: Window | null;
}

export interface SteamPopupManager {
	AddPopupCreatedCallback(cb: (popup: SteamPopup) => void): Registration;
	AddPopupDestroyedCallback(cb: (popup: SteamPopup) => void): Registration;
	m_mapPopups?: { values?(): Iterable<SteamPopup> };
}

export function popupManager(): SteamPopupManager | undefined {
	return Reflect.get(globalThis, 'g_PopupManager') as SteamPopupManager | undefined;
}

/** The first open popup window the predicate accepts, or null. */
export function findPopup(predicate: (win: any) => boolean): any {
	try {
		for (const popup of popupManager()?.m_mapPopups?.values?.() ?? []) {
			const win = popup?.window ?? popup?.m_popup;
			if (win && predicate(win)) return win;
		}
	} catch {
		/* treated as absent */
	}
	return null;
}

/** Steam's main client window ("SP Desktop_..."), or null when closed to the tray. */
export function mainWindow(): any {
	return findPopup((win) => typeof win.name === 'string' && win.name.startsWith('SP Desktop'));
}
