import { waitForChatFocusTarget } from './chatfocus';
import { focusSteam } from './backend';
import { deliveryMode, parseFallback, type ClickEnvelope, type ClickFallback, type FocusKind } from './click';
import { dlog } from './log';
import { canReplayHandler, invokeReplayHandler } from './replay';
import { DEFAULT_STEAM_ROUTE } from './routes';
import { mainWindow } from './steam';
import {
	openChatInOverlay,
	openChatOnDesktop,
	openClipInOverlay,
	openDialogInOverlay,
	openInOverlay,
	openMediaInOverlay,
	openPlaytimeDialog,
	openScreenshotInOverlay,
	currentClickSurface,
} from './overlay';

/** Canonical Steam URLs enter shared replay and durable dispatch here. */
const OPENURL_PREFIX = 'steam://openurl/';
let focusGeneration = 0;

/** A later click supersedes pending window discovery from earlier clicks. */
function requestFocus(kind: FocusKind, fallback: string | null, generation: number): void {
	void (async () => {
		const target = kind === 'chat' ? await waitForChatFocusTarget(fallback) : '';
		if (generation !== focusGeneration) return;
		if (target === null) { dlog('click-bridge: chat focus target unavailable; raise refused'); return; }
		await focusSteam(kind, target);
	})().catch((e: unknown) => dlog(`focus request failed: (enable verboseDiagnostics for details)`, () => `focus request failed: ${(e as Error)?.message ?? e}`));
}

/**
 * Raise the main window if it exists; closed to the tray, its popup is
 * destroyed and the appid-0 instance has no surface, so it is opened first
 * through the client's own URL executor (steam://open/main -- the same thing
 * launcher activation does). Returns true when the window already existed.
 */
async function ensureMainWindow(): Promise<boolean> {
	try {
		const win = mainWindow();
		if (win) {
			win.SteamClient?.Window?.BringToFront?.();
			return true;
		}
	} catch (e) {
		dlog(`click-bridge: raise failed: (enable verboseDiagnostics for details)`, () => `click-bridge: raise failed: ${(e as Error)?.message ?? e}`);
	}
	try {
		dlog('click-bridge: main window closed; opening it');
		const sc: any = Reflect.get(globalThis, 'SteamClient');
		await sc?.URL?.ExecuteSteamURL?.(DEFAULT_STEAM_ROUTE);
	} catch (e) {
		dlog(`click-bridge: open main failed: (enable verboseDiagnostics for details)`, () => `click-bridge: open main failed: ${(e as Error)?.message ?? e}`);
	}
	return false;
}

/**
 * Run a desktop door once the main window is up. A freshly created window is
 * POLLED for (its popup appearing in g_PopupManager) rather than trusted to a
 * fixed delay: on a slow start a blind timer fires the door against nothing
 * and the click is silently lost.
 */
async function afterMainWindow(fn: () => boolean | Promise<boolean>): Promise<boolean> {
	if (!(await ensureMainWindow())) {
		const present = await new Promise<boolean>((resolve) => {
			const deadline = Date.now() + 6000;
			const poll = window.setInterval(() => {
				const ready = mainWindow() !== null;
				if (!ready && Date.now() < deadline) return;
				window.clearInterval(poll);
				resolve(ready);
			}, 250);
		});
		if (!present) {
			dlog('click-bridge: main window did not appear; dispatch refused');
			return false;
		}
	}
	return fn();
}

type ActionFallback = Extract<ClickFallback, { kind: 'screenshot' | 'clip' | 'media' | 'requestplaytime' }>;

/**
 * One dispatch for the action tokens, on either surface: appid 0 is the
 * desktop instance (proven by the desktop chat fix; Steam's own desktop
 * clicks for these types open the media page and the playtime dialog in the
 * main window), any other appid the game's overlay. Adding a token here
 * covers both surfaces at once.
 */
async function runAction(appid: number, action: ActionFallback): Promise<boolean> {
	let opened: boolean;
	switch (action.kind) {
		case 'screenshot': opened = await openScreenshotInOverlay(appid, action.id); break;
		case 'clip': opened = await openClipInOverlay(appid, action.id); break;
		case 'media': opened = await openMediaInOverlay(appid); break;
		// The overlay renders this through the ingestion's dialog-request
		// list; the desktop has no container for it and uses the navigator
		// door instead. Both observed.
		case 'requestplaytime': opened = await (appid === 0 ? openPlaytimeDialog(0) : openDialogInOverlay(appid, 'requestplaytime'));
	}
	if (!opened) dlog(`click-bridge: ${appid === 0 ? 'desktop' : 'overlay'} door failed`);
	return opened;
}

/** Navigate once the window exists; a freshly created one needs its settle first. */
function desktopNavigate(route: string): Promise<boolean> {
	return afterMainWindow(async () => {
		try {
			const sc: any = Reflect.get(globalThis, 'SteamClient');
			if (typeof sc?.URL?.ExecuteSteamURL !== 'function') return false;
			dlog('click-bridge: desktop dispatch', () => `click-bridge: desktop ${route}`);
			return (await sc.URL.ExecuteSteamURL(route)) !== false;
		} catch (e) {
			dlog(`click-bridge: navigate failed: (enable verboseDiagnostics for details)`, () => `click-bridge: navigate failed: ${(e as Error)?.message ?? e}`);
			return false;
		}
	});
}

function isDesktopOnlyRoute(route: string): boolean {
	return route === DEFAULT_STEAM_ROUTE || route.startsWith('steam://millennium/');
}

const OVERLAY_SETTINGS_ROUTES = new Set([
	'steam://settings/system',
	// Steam's HardwareUpdate toast opens Controller on desktop, System in-game.
	'steam://settings/controller',
]);

async function dispatchUrl(focusedAppId: number, route: string): Promise<boolean> {
	if (focusedAppId === 0 || isDesktopOnlyRoute(route)) return desktopNavigate(route);
	let opened: boolean;
	if (route.startsWith(OPENURL_PREFIX)) {
		opened = await openInOverlay(focusedAppId, route.slice(OPENURL_PREFIX.length));
	} else if (OVERLAY_SETTINGS_ROUTES.has(route)) {
		opened = await openDialogInOverlay(focusedAppId, 'settings');
	} else if (route.startsWith('steam://nav/')) {
		dlog('click-bridge: inert in-game, mirrors Steam', () => `click-bridge: inert in-game, mirrors Steam: ${route}`);
		return true;
	} else {
		dlog('click-bridge: unbridgeable route', () => `click-bridge: unbridgeable route ${route}`);
		return false;
	}
	if (!opened) dlog('click-bridge: overlay door failed');
	return opened;
}

function dispatchFallback(focusedAppId: number, fallback: ClickFallback): Promise<boolean> {
	switch (fallback.kind) {
		case 'chatroom':
			// Older envelopes can still carry this session-dependent action. Refuse
			// before creating or raising a window; only their captured callback is safe.
			dlog('click-bridge: group chat has no durable fallback');
			return Promise.resolve(false);
		case 'chat':
			// Chat owns its window and focus; preparing main opens an extra window.
			return focusedAppId > 0 ? openChatInOverlay(focusedAppId, fallback.steamid) : openChatOnDesktop(fallback.steamid);
		case 'url':
			return dispatchUrl(focusedAppId, fallback.url);
		default:
			return focusedAppId > 0 ? runAction(focusedAppId, fallback) : afterMainWindow(() => runAction(0, fallback));
	}
}

export async function dispatchClick(envelope: ClickEnvelope): Promise<void> {
	const generation = ++focusGeneration;
	try {
		const surface = await currentClickSurface();
		if (!surface) {
			dlog('click-bridge: current surface unknown; dispatch refused');
			return;
		}
		const { runningAppId, focusedAppId } = surface;
		dlog(`click-bridge: surface capture=${envelope.captureAppId} current=${focusedAppId} running=${runningAppId}`);
		// Choose the destination before raising Steam can change the focus signal.
		if (
			focusedAppId === 0 && envelope.captureAppId === 0 && envelope.focus !== 'chat' &&
			canReplayHandler(envelope.token, focusedAppId) &&
			!(await afterMainWindow(() => true))
		) return;
		const replayed = envelope.captureAppId === focusedAppId && invokeReplayHandler(envelope.token, focusedAppId);
		const mode = deliveryMode(envelope, replayed);
		if (mode === 'replay') {
			dlog(`click-bridge: replay token=${envelope.token.slice(0, 8)}`);
			if (focusedAppId === 0) requestFocus(envelope.focus, envelope.fallback, generation);
			return;
		}
		const fallback = mode === 'fallback' ? parseFallback(envelope.fallback) : null;
		if (!fallback) {
			dlog(`click-bridge: no verified fallback token=${envelope.token.slice(0, 8)}`);
			return;
		}
		dlog('click-bridge: fallback dispatch', () => `click-bridge: fallback ${envelope.fallback}`);
		if (
			(await dispatchFallback(focusedAppId, fallback)) &&
			(focusedAppId === 0 || (fallback.kind === 'url' && isDesktopOnlyRoute(fallback.url)))
		) {
			requestFocus(envelope.focus, envelope.fallback, generation);
		}
	} catch (e) {
		dlog(`click-bridge failed: (enable verboseDiagnostics for details)`, () => `click-bridge failed: ${(e as Error)?.message ?? e}`);
	}
}
