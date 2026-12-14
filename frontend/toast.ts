import { firstFiber } from './fiber';

/**
 * One Steam toast popup, identified once. Steam names each toast window
 * `notificationtoasts_<id>_desktop` (desktop surface) or
 * `notificationtoasts_uid<appid>-<id>` (a game's overlay surface). An overlay
 * toast targets that overlay's browser, and Steam's popup constructor then
 * appends `_uid<pid>` (`m_strName+="_uid"+target_browser.m_unPID`), so the
 * name also proves which game process the toast rendered in. The id is
 * deliberately opaque: Steam uses counters, Millennium "undefined". Only the
 * desktop suffix or a validated overlay appid decides the surface; any other
 * toast-prefixed name has an unknown surface and Steam keeps its toast.
 */
export interface Toast {
	name: string;
	/** Steam's notification id, or null when the surface is unknown. */
	id: string | null;
	/** 0 for the desktop, the overlay appid in game, null when unknown. */
	captureAppId: number | null;
	/** The overlay's process ID from the name; null on the desktop or when absent. */
	capturePid: number | null;
}

const PREFIX = 'notificationtoasts_';
const DESKTOP = /^notificationtoasts_([^\u0000- ]+)_desktop$/;
const OVERLAY = /^notificationtoasts_uid(\d+)-([^\u0000- ]+?)(?:_uid(\d+))?$/;

function uint32(digits: string | undefined, min: number): number | null {
	const value = Number(digits);
	return digits !== undefined && Number.isInteger(value) && value >= min && value <= 0xffffffff ? value : null;
}

/** Null for a popup that is not a toast at all. */
export function parseToastName(name: unknown): Toast | null {
	if (typeof name !== 'string' || !name.startsWith(PREFIX)) return null;
	const unknown: Toast = { name, id: null, captureAppId: null, capturePid: null };
	if (name.length > 512 || /[\u0000- ]/.test(name)) return unknown;
	const desktop = DESKTOP.exec(name);
	const overlay = OVERLAY.exec(name);
	if (Boolean(desktop) === Boolean(overlay)) return unknown;
	if (desktop) return { name, id: desktop[1], captureAppId: 0, capturePid: null };
	const appid = uint32(overlay![1], 1);
	return appid !== null
		? { name, id: overlay![2], captureAppId: appid, capturePid: uint32(overlay![3], 1) }
		: unknown;
}

export function captureAppIdFromToastName(name: string): number | null {
	return parseToastName(name)?.captureAppId ?? null;
}

/**
 * The toast's React fibers. `first` is the first fiber in the popup
 * document; `root` is the HostPortal fiber (tag 4) whose container lives in
 * this popup, since the toast is portal-rendered from the main window's tree
 * and rooting any higher sweeps the whole Steam UI (the 673-candidate
 * incident in docs/decisions/click-replay.md). Without a portal, `root` is
 * the highest fiber still in the popup document.
 */
export interface ToastTree {
	first: any;
	root: any;
	viaPortal: boolean;
}

export function toastTree(win: Window): ToastTree | null {
	const doc = win.document;
	if (!doc) return null;
	const first = firstFiber(doc);
	if (!first) return null;
	let cur = first;
	let best = first;
	for (let up = 0; cur && up < 80; up++) {
		try {
			if (cur.tag === 4 && cur.stateNode?.containerInfo?.ownerDocument === doc) {
				return { first, root: cur, viaPortal: true };
			}
			const sn = cur.stateNode;
			if (sn && typeof sn === 'object' && sn.ownerDocument === doc) best = cur;
			// A host fiber in ANOTHER document means the portal boundary was
			// passed without matching; everything above is main-window tree.
			if (sn && typeof sn === 'object' && sn.ownerDocument && sn.ownerDocument !== doc) break;
		} catch {
			/* hostile getters must not stop the climb */
		}
		cur = cur.return;
	}
	return { first, root: best, viaPortal: false };
}
