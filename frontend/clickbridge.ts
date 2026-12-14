import { waitForChatFocusTarget } from './chatfocus';
import { focusSteam } from './backend';
import { chatSteamId, deliveryMode, type ClickEnvelope, type FocusKind, type NavCall } from './click';
import { dlog, safeJson } from './log';
import { canReplayHandler, invokeReplayHandler } from './replay';
import { DEFAULT_STEAM_ROUTE } from './routes';
import { mainWindow } from './steam';
import { currentClickSurface, openChat, runNavigatorCall, surfaceInstance } from './overlay';

/** Canonical Steam URLs enter shared replay and durable dispatch here. */
let focusGeneration = 0;

/** A later click supersedes pending window discovery from earlier clicks. */
function requestFocus(kind: FocusKind, call: NavCall | null, generation: number): void {
	void (async () => {
		const target = kind === 'chat' ? await waitForChatFocusTarget(chatSteamId(call)) : '';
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

/** Poll until `ready` or the deadline; resolves with the last answer. */
function pollUntil(ready: () => boolean, deadline: number): Promise<boolean> {
	if (ready()) return Promise.resolve(true);
	return new Promise<boolean>((resolve) => {
		const poll = window.setInterval(() => {
			const done = ready();
			if (!done && Date.now() < deadline) return;
			window.clearInterval(poll);
			resolve(done);
		}, 250);
	});
}

const WINDOW_DEADLINE_MS = 6000;

/**
 * Ensure the main window exists. A freshly created window is POLLED for
 * rather than trusted to a fixed delay: on a slow start a blind timer fires
 * against nothing and the click is silently lost. Resolves whether the window
 * was already there (`existing`), and false-y `ready` on timeout.
 */
async function ensureDesktop(): Promise<{ ready: boolean; existing: boolean; deadline: number }> {
	const deadline = Date.now() + WINDOW_DEADLINE_MS;
	const existing = await ensureMainWindow();
	if (existing) return { ready: true, existing, deadline };
	const ready = await pollUntil(() => mainWindow() !== null, deadline);
	if (!ready) dlog('click-bridge: main window did not appear; dispatch refused');
	return { ready, existing, deadline };
}

/** Run `fn` once the main window exists; URL execution and replay need no navigator. */
async function afterMainWindow(fn: () => boolean | Promise<boolean>): Promise<boolean> {
	return (await ensureDesktop()).ready ? fn() : false;
}

/**
 * Run a call on the main window's navigator once it is usable. A visible
 * window can still lack one, and a recreated window builds a new one while
 * the old navigator keeps pointing at the closed window's router, so after
 * recreation only the replacement counts. A timeout refuses the click.
 */
async function onDesktopNavigator(call: Parameters<typeof runNavigatorCall>[2]): Promise<boolean> {
	const stale = surfaceInstance(0)?.Navigator;
	const { ready, existing, deadline } = await ensureDesktop();
	if (!ready) return false;
	const usable = () => {
		const nav = surfaceInstance(0)?.Navigator;
		return Boolean(nav) && typeof nav === 'object' && (existing || nav !== stale);
	};
	if (!(await pollUntil(usable, deadline))) {
		dlog(`click-bridge: main window navigator ${existing ? 'missing' : 'not rebuilt'}; dispatch refused`);
		return false;
	}
	return runNavigatorCall(0, 0, call);
}

/** Steam's URL executor on the desktop, once the window exists. */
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

/**
 * Run the durable call on the surface the click landed on: appid 0 is the main
 * window, any other appid that game's overlay. The call is what Steam's own
 * toast handler makes on its surface navigator, so where Steam's in-game toast
 * does nothing (the overlay navigator's App is empty) this does nothing too.
 */
function dispatchCall(focusedAppId: number, focusedPid: number, call: NavCall): Promise<boolean> {
	switch (call.call) {
		case 'ShowFriendChatDialog':
			// Chat owns its window and focus; preparing main opens an extra window.
			return openChat(focusedAppId, focusedPid, call.args[0]);
		case 'ExecuteSteamURL':
			// The neutral and Millennium destinations live in the desktop client.
			return desktopNavigate(call.args[0]);
		default:
			return focusedAppId > 0
				? runNavigatorCall(focusedAppId, focusedPid, call)
				: onDesktopNavigator(call);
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
		const { runningAppId, focusedAppId, focusedPid } = surface;
		dlog(`click-bridge: surface capture=${envelope.captureAppId} current=${focusedAppId} running=${runningAppId}${focusedAppId > 0 ? ` pid=${focusedPid}` : ''}`);
		// Choose the destination before raising Steam can change the focus signal.
		if (
			focusedAppId === 0 && envelope.captureAppId === 0 && envelope.focus !== 'chat' &&
			canReplayHandler(envelope.token, focusedAppId, focusedPid) &&
			!(await afterMainWindow(() => true))
		) return;
		const replayed = envelope.captureAppId === focusedAppId && invokeReplayHandler(envelope.token, focusedAppId, focusedPid);
		const mode = deliveryMode(envelope, replayed);
		if (mode === 'replay') {
			dlog(`click-bridge: replay token=${envelope.token.slice(0, 8)}`);
			if (focusedAppId === 0) requestFocus(envelope.focus, envelope.call, generation);
			return;
		}
		const call = mode === 'fallback' ? envelope.call : null;
		if (!call) {
			dlog(`click-bridge: no verified fallback token=${envelope.token.slice(0, 8)}`);
			return;
		}
		dlog(`click-bridge: fallback ${call.call}`, () => `click-bridge: fallback ${safeJson(call)}`);
		if ((await dispatchCall(focusedAppId, focusedPid, call)) && (focusedAppId === 0 || call.call === 'ExecuteSteamURL')) {
			requestFocus(envelope.focus, call, generation);
		}
	} catch (e) {
		dlog(`click-bridge failed: (enable verboseDiagnostics for details)`, () => `click-bridge failed: ${(e as Error)?.message ?? e}`);
	}
}
