import { toastDismissal } from './dismiss';
import { hostMethod } from './host';
import { CLICK_PAYLOAD_PREFIX, captureAppIdFromToastName, encodeClickEnvelope, focusKindFor, newClickToken } from './click';
import { typeName } from './generated/notifications';
import { setIdentity } from './identity';
import { notificationFromToast, type DecodedNotification } from './notification';
import { dlog, safeJson } from './log';
import { trackOverlayFocus } from './overlay';
import { clientOverlayAction, clientRoute, DEFAULT_STEAM_ROUTE, serverRoute } from './routes';
import { startDevControl } from './devfire';
import { stashToastHandler } from './replay';
import { registerSteamUrlClicks } from './steamurl';
import { loadSettings, parseCallableJson, settings, settingsLoaded, settingsReady } from './settings';
import { loadUrlTemplates } from './urlstore';
import { splitToastText } from './toasttext';
import { presentationFor } from './presentation';
import { loadPlatform } from './platform';

/**
 * Steam draws every notification as its own CEF popup window, named
 * `notificationtoasts_<N>_desktop`. The window title is all the compositor can
 * see; the text a person reads only exists in that popup's DOM. So the bridge
 * has to live in here, where the document is reachable.
 *
 * This file owns the popup lifecycle: hook the popup manager, wait for a toast
 * to paint, deliver it once, dismiss it through Steam if asked. What a click does lives
 * elsewhere -- replay.ts stashes Steam's own click handler from the toast's
 * tree, and the click bridge re-runs it; notification.ts decodes Steam's
 * attached object for the log line.
 *
 * `g_PopupManager` is not public API. It is what the shipping
 * kitsune-notifications plugin uses to find the same windows, which is the only
 * reason to trust it. If Valve renames it, `installHook` gives up quietly after
 * MANAGER_RETRY_LIMIT tries and the bridge goes silent rather than throwing.
 */
interface SteamPopup {
	window?: (Window & typeof globalThis) | null;
}

interface Registration {
	Unregister(): void;
}

interface SteamPopupManager {
	AddPopupCreatedCallback(cb: (popup: SteamPopup) => void): Registration;
	AddPopupDestroyedCallback(cb: (popup: SteamPopup) => void): Registration;
}

const TOAST_PREFIX = 'notificationtoasts_';

/**
 * Positional over the ffi bridge: title, body, image, route, ingame, suppressPopup.
 * The final flag requests Windows history-only delivery. (The old
 * callable transport mapped a multi-key argument object onto Lua parameters
 * in no defined order -- summary and body once arrived swapped -- which is
 * why everything used to travel as one JSON string.)
 */
const notify = hostMethod('Notify');
const identity = hostMethod('Identity');

/**
 * The popup window exists before it has painted, so a single settle delay is a
 * guess that goes wrong on a slow frame. Poll for content instead: a late toast
 * is delivered late rather than delivered empty.
 */
const READ_INTERVAL_MS = 80;
const READ_ATTEMPTS = 15; // ~1.2s before giving up on a toast

const MANAGER_RETRY_MS = 500;
const MANAGER_RETRY_LIMIT = 60; // ~30s, covers a cold Steam start

/** Toast names already sent, so a re-fired callback cannot double-notify. */
const delivered = new Set<string>();
const registrations: Registration[] = [];

function routeFor(notification: DecodedNotification): string | null {
	if (notification.source === 'millennium') return notification.fallback;
	return notification.source === 'client'
		? clientRoute(notification.type, notification.fields)
		: serverRoute(notification.server);
}

// --------------------------------------------------------------------------
// toast capture
// --------------------------------------------------------------------------

function toastName(popup: SteamPopup): string | null {
	const name = popup.window?.name;
	if (!name || name.indexOf(TOAST_PREFIX) !== 0) return null;
	return name;
}

/**
 * The capsule or avatar the toast is showing. Game art comes from Steam's own
 * virtual host and a friend's avatar from the public CDN; the helper knows how
 * to resolve either, so the raw reference is passed through untouched.
 */
function toastImage(win: Window): string | null {
	try {
		const first = Array.from(win.document?.images ?? [])
			.map((i) => i.src)
			.find(Boolean);
		return first ?? null;
	} catch {
		return null;
	}
}

/**
 * Wait for the toast to paint, then hand it to deliverToast. Polls at
 * READ_INTERVAL_MS for up to READ_ATTEMPTS (~1.2s); a toast that closes first
 * or never paints is logged and dropped, never delivered empty.
 */
function readWhenPainted(win: Window, name: string, attempt: number = 0): void {
	if (win.closed) {
		dlog(`toast ${name} closed before it painted`);
		return;
	}

	const text = (win.document?.body?.innerText ?? '').trim();

	if (!text) {
		if (attempt < READ_ATTEMPTS) {
			setTimeout(() => readWhenPainted(win, name, attempt + 1), READ_INTERVAL_MS);
		} else {
			dlog(`toast ${name} never painted any text`);
		}
		return;
	}

	void deliverToast(win, name, text).catch((e: unknown) =>
		dlog(`toast ${name} left open: notify failed: (enable verboseDiagnostics for details)`, () => `toast ${name} left open: notify failed: ${(e as Error)?.message ?? e}`));
}

/**
 * Deliver one painted toast: at most once per popup name, never throwing, and
 * only after a successful read. Steam owns dismissal and popup cleanup; a
 * toast this function could not read stays on screen rather than being
 * silently swallowed.
 */
async function deliverToast(win: Window, name: string, text: string): Promise<void> {
	if (delivered.has(name)) return;
	delivered.add(name);
	const dismiss = toastDismissal(win);

	const { title, body } = splitToastText(text);
	const image = toastImage(win);
	const fromToast = notificationFromToast(win);
	// Steam's render surface can remain the overlay after alt-tab.
	const captureAppId = captureAppIdFromToastName(name);
	const overlayCtx = captureAppId !== null && captureAppId > 0;

	let type: number | undefined;
	let kind: string | undefined;
	let catalogRoute: string | null = null;
	let overlayAction: string | null = null;
	try {
		if (fromToast) {
			type = fromToast.type;
			kind = fromToast.source === 'millennium' ? fromToast.kind : typeName(type);
			catalogRoute = routeFor(fromToast);
			if (fromToast.source === 'client') overlayAction = clientOverlayAction(type, fromToast.fields);
            dlog(`from-toast ${name} type=${type} (${kind}) source=${fromToast.source}`, () => {
                const detail = fromToast.source === 'server'
                    ? `server type=${fromToast.server.type} url=${fromToast.server.url ?? ''} body=${safeJson(fromToast.server.body)}`
                    : fromToast.source === 'millennium'
                        ? `millennium fallback=${fromToast.fallback}`
                        : `fields=${safeJson(fromToast.fields)}`;
                return `from-toast ${name} type=${type} (${kind}) source=${fromToast.source} ${detail}`.slice(0, 700);
            });
		} else {
			kind = 'Unknown';
			catalogRoute = DEFAULT_STEAM_ROUTE;
			dlog(`from-toast ${name} unknown: no attached notification`);
		}
	} catch (e) {
		dlog(`from-toast ${name} failed: (enable verboseDiagnostics for details)`, () => `from-toast ${name} failed: ${(e as Error)?.message ?? e}`);
		catalogRoute = null;
		overlayAction = null;
	}
	// Capture the handler before any await: Steam may unmount this popup while
	// settings or the backend are answering. A toast painted before the first
	// settings load stashes early, then waits so the loaded settings decide.
	const token = newClickToken();
	let stashed: boolean | null = null;
	const stash = () => {
		try { return stashToastHandler(win, name, token); }
		catch (e) {
			dlog(`click envelope failed for ${name}: (enable verboseDiagnostics for details)`, () => `click envelope failed for ${name}: ${(e as Error)?.message ?? e}`);
			return false;
		}
	};
	if (!settingsLoaded()) {
		stashed = stash();
		await settingsReady();
	}
	const snapshot = settings();
	let policy = presentationFor(snapshot, captureAppId, 'unknown');
	const suppressed = !policy.sendNative;
	let clickPayload = '';
	let replayable = false;
	const fallback = catalogRoute ?? (overlayAction ? `action:${overlayAction}` : null);
	if (!suppressed) {
		try {
			replayable = stashed ?? stash();
			if (captureAppId !== null && (replayable || fallback)) {
				clickPayload =
					CLICK_PAYLOAD_PREFIX +
					encodeClickEnvelope({
						v: 1,
						token,
						captureAppId,
						fallback,
						focus: focusKindFor(type, fallback),
					});
			}
		} catch (e) {
			dlog(`click envelope failed for ${name}: (enable verboseDiagnostics for details)`, () => `click envelope failed for ${name}: ${(e as Error)?.message ?? e}`);
		}
	}
	// Normal delivery never waits for a platform probe.
	if (policy.sendNative && (overlayCtx ? snapshot.notificationCenterOnlyInGame : snapshot.notificationCenterOnlyOutsideGame)) {
		policy = presentationFor(snapshot, captureAppId, await loadPlatform());
	}
	dlog(
        `toast ${name} -> ${safeJson({ type, kind, replayable, click: Boolean(clickPayload), ...policy })}` +
            (suppressed ? ' (suppressed: notifications off)' : ''),
        () => `toast ${name} -> ${safeJson({ title, body, image, type, kind, replayable, fallback, click: Boolean(clickPayload), ...policy })}` +
			(suppressed ? ` (suppressed: ${captureAppId === null ? 'unknown surface' : `${overlayCtx ? 'in-game' : 'desktop'} notifications off`})` : ''),
	);
	if (policy.sendNative) {
		const result = await notify(title, body, image ?? '', clickPayload, '', String(policy.suppressPopup));
		// The acknowledgement confirms helper launch, not actual banner display.
		if (result !== 'ok' && result !== '"ok"') {
			dlog(`toast ${name} left open: backend refused delivery`, () => `toast ${name} left open: backend answered ${String(result).slice(0, 60)}`);
			return;
		}
	}
	// A removal or master-off toggle during delivery must preserve Steam’s toast.
	if (!settings().integrationEnabled) return;
	if (!policy.showSteam) {
		// Closing the CEF window directly leaves Steam's animation queue holding
		// stale popups. Its bound callback removes the toast and unmounts it.
		if (!dismiss) { dlog(`toast ${name} left open: native dismissal unavailable`); return; }
		try { if (!win.closed) dismiss(); }
		catch (e) { dlog(`could not dismiss ${name}: (enable verboseDiagnostics for details)`, () => `could not dismiss ${name}: ${(e as Error)?.message ?? e}`); }
	}
}

async function loadIdentity(): Promise<void> {
	try {
		const parsed = parseCallableJson<{ steamid64?: string }>(await identity(), {});
		const id = setIdentity(parsed?.steamid64);
		dlog('identity: loaded', () => `identity: steamid64=${id ?? '(none)'}`);
	} catch (e) {
		dlog(`identity failed: (enable verboseDiagnostics for details)`, () => `identity failed: ${(e as Error)?.message ?? e}`);
	}
}

function onPopupCreated(popup: SteamPopup): void {
	const name = toastName(popup);
	if (!name || !popup.window) return;
	readWhenPainted(popup.window, name, 0);
}

function onPopupDestroyed(popup: SteamPopup): void {
	const name = toastName(popup);
	// Names carry an incrementing counter, so a destroyed one never comes back.
	// Dropping it here keeps the set from growing for the life of the session.
	if (name) delivered.delete(name);
}

function installHook(attempt: number = 0): void {
	const mgr = Reflect.get(globalThis, 'g_PopupManager') as SteamPopupManager | undefined;

	if (!mgr) {
		if (attempt < MANAGER_RETRY_LIMIT) {
			setTimeout(() => installHook(attempt + 1), MANAGER_RETRY_MS);
		} else {
			(globalThis as any).__snnHookState = 'failed';
			dlog('g_PopupManager never appeared; bridge inactive');
		}
		return;
	}

	try {
		registrations.push(mgr.AddPopupCreatedCallback(onPopupCreated));
		registrations.push(mgr.AddPopupDestroyedCallback(onPopupDestroyed));
		(globalThis as any).__snnHookState = 'installed';
		dlog('hook installed');
	} catch (e) {
		(globalThis as any).__snnHookState = 'failed';
		dlog(`hook failed: (enable verboseDiagnostics for details)`, () => `hook failed: ${(e as Error)?.message ?? e}`);
	}
}

export function startNativeNotifications(): () => void {
	void loadSettings();
	void loadPlatform();
	void loadIdentity();
	void loadUrlTemplates().then((summary) => dlog('url templates: loaded', () => `url templates: ${summary}`));
	trackOverlayFocus();
	installHook();
	const stopDevFire = startDevControl();
	// Linux and Windows return the durable envelope through the canonical
	// steam://steam-native-notifications/notification/<payload> URL.
	const steamUrl = registerSteamUrlClicks();

	return () => {
		stopDevFire();
		try {
			steamUrl?.unregister();
		} catch {
			/* Steam tore the dispatch down first; nothing to release. */
		}
		for (const r of registrations.splice(0)) {
			try {
				r.Unregister();
			} catch {
				/* Steam tore the manager down first; nothing to release. */
			}
		}
	};
}
