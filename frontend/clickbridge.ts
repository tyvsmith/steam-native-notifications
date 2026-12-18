import { waitForChatFocusTarget } from './chatfocus';
import { focusSteam } from './backend';
import { chatSteamId, type ClickEnvelope, type FocusKind } from './click';
import { dlog } from './log';
import { canReplayHandler, invokeReplayHandler } from './replay';
import { DEFAULT_STEAM_ROUTE } from './routes';
import { mainWindow } from './steam';
import { currentClickSurface } from './overlay';

/** Canonical Steam URLs enter shared replay and durable dispatch here. */
let focusGeneration = 0;

/** A later click supersedes pending window discovery from earlier clicks. */
function requestFocus(kind: FocusKind, route: string | null, generation: number): void {
	void (async () => {
		const target = kind === 'chat' ? await waitForChatFocusTarget(chatSteamId(route)) : '';
		if (generation !== focusGeneration) return;
		if (target === null) { dlog('click-bridge: chat focus target unavailable; raise refused'); return; }
		await focusSteam(kind, target);
	})().catch((e: unknown) => dlog(`focus request failed: (enable verboseDiagnostics for details)`, () => `focus request failed: ${(e as Error)?.message ?? e}`));
}

/**
 * Raise the main window if it exists; closed to the tray, its popup is
 * destroyed, so it is opened first through the client's own URL executor
 * (steam://open/main -- the same thing launcher activation does). Returns
 * true when the window already existed.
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
 * Run `fn` once the main window is up. A freshly created window is POLLED for
 * rather than trusted to a fixed delay: on a slow start a blind timer fires
 * against nothing and the click is silently lost.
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

/** Steam's own URL executor, in the desktop client. */
async function executeSteamUrl(route: string): Promise<boolean> {
	try {
		const sc: any = Reflect.get(globalThis, 'SteamClient');
		if (typeof sc?.URL?.ExecuteSteamURL !== 'function') return false;
		dlog('click-bridge: desktop dispatch', () => `click-bridge: desktop ${route}`);
		return (await sc.URL.ExecuteSteamURL(route)) !== false;
	} catch (e) {
		dlog(`click-bridge: navigate failed: (enable verboseDiagnostics for details)`, () => `click-bridge: navigate failed: ${(e as Error)?.message ?? e}`);
		return false;
	}
}

/**
 * steam://friends/message opens chat in Steam's default popup context, which a
 * running game's overlay takes over (OverlayBrowserCreated calls
 * SetDefaultPopupContext), so chat opens on the desktop explicitly:
 * FriendStore.GetFriend(account).OpenChatDialog(main window browserInfo).
 */
async function openDesktopChat(steamid64: string): Promise<boolean> {
	try {
		const account = BigInt(steamid64) - 76561197960265728n;
		const browserInfo = Reflect.get(globalThis, 'SteamUIStore')?.WindowStore?.MainWindowInstance?.params?.browserInfo;
		const friend = Reflect.get(globalThis, 'g_FriendsUIApp')?.FriendStore?.GetFriend?.(Number(account));
		if (account <= 0n || account > 0xffffffffn || !browserInfo || typeof friend?.OpenChatDialog !== 'function') {
			dlog('click-bridge: desktop chat unavailable');
			return false;
		}
		dlog('click-bridge: desktop chat');
		// A blocked friend opens the profile instead and answers null.
		return (await friend.OpenChatDialog(browserInfo)) !== false;
	} catch (e) {
		dlog(`click-bridge: desktop chat failed: (enable verboseDiagnostics for details)`, () => `click-bridge: desktop chat failed: ${(e as Error)?.message ?? e}`);
		return false;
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
		if (envelope.captureAppId === focusedAppId && invokeReplayHandler(envelope.token, focusedAppId, focusedPid)) {
			dlog(`click-bridge: replay token=${envelope.token.slice(0, 8)}`);
			if (focusedAppId === 0) requestFocus(envelope.focus, envelope.fallback, generation);
			return;
		}
		const route = envelope.fallback;
		if (!route) {
			dlog(`click-bridge: no verified fallback token=${envelope.token.slice(0, 8)}`);
			return;
		}
		// Every fallback runs on the desktop, whatever the surface. Chat owns its
		// window and focus; preparing main would open an extra window.
		dlog('click-bridge: fallback dispatch', () => `click-bridge: fallback ${route}`);
		const steamid = chatSteamId(route);
		const opened = steamid ? openDesktopChat(steamid) : afterMainWindow(() => executeSteamUrl(route));
		if (await opened) requestFocus(envelope.focus, route, generation);
	} catch (e) {
		dlog(`click-bridge failed: (enable verboseDiagnostics for details)`, () => `click-bridge failed: ${(e as Error)?.message ?? e}`);
	}
}
