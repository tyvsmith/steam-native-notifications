import { NOTIFICATION_TYPE_NAMES } from './generated/notifications';

export const STEAM_URL_SECTION = 'steam-native-notifications';
export const STEAM_URL_RESOURCE = 'notification';

export type FocusKind = 'chat' | 'main';

/**
 * The call Steam's own toast handler makes, described as data so it survives
 * a Steam restart inside the OS notification. The click bridge runs it on the
 * navigator of the surface the click lands on (docs/steam-routing.md, catalog).
 * `call` names the Steam method; every name and argument shape is allowlisted
 * here, so envelope data can never reach an arbitrary navigator path.
 *
 *   App, SteamWeb, Settings, Media.*, RequestPlaytimeDialog  the surface navigator
 *   ShowFriendChatDialog  FriendsUI chat with the window instance's browserInfo
 *   ExecuteSteamURL       the desktop client's URL executor (Millennium, unknown types)
 */
export type NavCall =
	| { call: 'App'; args: [number] }
	| { call: 'SteamWeb'; args: [string] }
	| { call: 'Settings'; args: [SettingsPage] }
	| { call: 'Media.Grid'; args: [] }
	| { call: 'Media.Screenshot'; args: [string] }
	| { call: 'Media.Clip'; args: [string] }
	| { call: 'RequestPlaytimeDialog'; args: ['manual'] }
	| { call: 'ShowFriendChatDialog'; args: [string] }
	| { call: 'ExecuteSteamURL'; args: [string] };

/** The only settings pages a Steam toast opens: SystemUpdate and HardwareUpdateAvailable. */
export type SettingsPage = 'System' | 'Controller';

export interface ClickEnvelope {
	v: 2;
	token: string;
	/** 0 is the desktop surface; a positive value is the overlay appid. */
	captureAppId: number;
	/** The durable call; null means exact replay only. */
	call: NavCall | null;
	/** Desktop window family: controls replay preparation and platform focus. */
	focus: FocusKind;
}

const TOKEN = /^[a-f0-9]{32}$/;
const ENCODED = /^[A-Za-z0-9_-]+$/;
const MEDIA_ID = /^[A-Za-z0-9_.-]{1,128}$/;
const STEAMID64 = /^\d{17}$/;
const MAX_ENCODED_ENVELOPE = 8192;
const UNSAFE_ROUTE_CHARACTER = /[\p{White_Space}\p{Cc}\p{Cf}]/u;

function fitsClickEnvelope(call: NavCall): boolean {
	return (
		encodeClickEnvelope({
			v: 2,
			token: '0'.repeat(32),
			captureAppId: 0xffffffff,
			call,
			focus: 'chat',
		}).length <= MAX_ENCODED_ENVELOPE
	);
}

function boundedUrl(value: unknown, scheme: RegExp): value is string {
	return (
		typeof value === 'string' &&
		value.length > 0 &&
		value.length <= 4096 &&
		scheme.test(value) &&
		!UNSAFE_ROUTE_CHARACTER.test(value)
	);
}

/**
 * ExecuteSteamURL runs only what the plugin emits: the neutral main window and
 * Millennium's own steam://millennium/ routes (docs/steam-routing.md).
 */
const EXECUTABLE_STEAM_URL = /^steam:\/\/(?:open\/main|millennium\/[A-Za-z0-9_\-/]+)$/;

/**
 * SteamWeb takes http(s) pages, plus only the steam:// destinations seen in
 * Steam's toast handlers (`steam://open/apprunningcontrols`) and server body
 * links (`steam://open/main`, `steam://store/<appid>`).
 */
const STEAMWEB_URL = /^(?:https?:\/\/[A-Za-z0-9]|steam:\/\/(?:open\/(?:main|apprunningcontrols)|store\/\d{1,10}\/?)$)/;

/** A Millennium destination ExecuteSteamURL may run. */
export function validSteamUrl(value: unknown): value is string {
	return boundedUrl(value, EXECUTABLE_STEAM_URL) && fitsClickEnvelope({ call: 'ExecuteSteamURL', args: [value] });
}

/** A URL SteamWeb may open; routes.ts and version-1 decoding share it. */
export function validSteamWebUrl(value: unknown): value is string {
	return boundedUrl(value, STEAMWEB_URL);
}

function validArgs(call: string, args: unknown[]): boolean {
	const [arg] = args;
	switch (call) {
		case 'App':
			return args.length === 1 && typeof arg === 'number' && Number.isInteger(arg) && arg > 0 && arg <= 0xffffffff;
		case 'SteamWeb':
			return args.length === 1 && validSteamWebUrl(arg);
		case 'Settings':
			return args.length === 1 && (arg === 'System' || arg === 'Controller');
		case 'Media.Grid':
			return args.length === 0;
		case 'Media.Screenshot':
		case 'Media.Clip':
			return args.length === 1 && typeof arg === 'string' && MEDIA_ID.test(arg);
		case 'RequestPlaytimeDialog':
			return args.length === 1 && arg === 'manual';
		case 'ShowFriendChatDialog':
			return args.length === 1 && typeof arg === 'string' && STEAMID64.test(arg);
		case 'ExecuteSteamURL':
			return args.length === 1 && boundedUrl(arg, EXECUTABLE_STEAM_URL);
		default:
			return false;
	}
}

export function validNavCall(value: unknown): value is NavCall {
	if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
	const item = value as Record<string, unknown>;
	return (
		Object.keys(item).length === 2 &&
		typeof item.call === 'string' &&
		Array.isArray(item.args) &&
		validArgs(item.call, item.args) &&
		fitsClickEnvelope(item as NavCall)
	);
}

/**
 * The canonical click URL for one capture. An invalid call would make the
 * whole envelope undecodable, replay token included, so only the call is
 * dropped; `dropped` names its method, without arguments, for the log.
 */
export function clickUrlFor(
	token: string,
	captureAppId: number,
	call: NavCall | null,
	type: number | undefined,
): { url: string; dropped: string | null } {
	const dropped = call === null || validNavCall(call) ? null : String((call as { call?: unknown }).call).slice(0, 40);
	const kept = dropped === null ? call : null;
	const url = steamNotificationUrl(encodeClickEnvelope({ v: 2, token, captureAppId, call: kept, focus: focusKindFor(type, kept) }));
	return { url, dropped };
}

/**
 * Version-1 envelopes, still sitting in notification-daemon history, carry
 * the older steam:// route or action token. Each maps onto the call its
 * route stood for (docs/steam-routing.md, "Version-1 fallbacks"). Group-chat
 * tokens and anything unrecognized map to null: no durable action.
 */
export function legacyCall(fallback: string): NavCall | null {
	let call: NavCall | null = null;
	let match: RegExpExecArray | null;
	if (fallback === 'action:media') call = { call: 'Media.Grid', args: [] };
	else if (fallback === 'action:requestplaytime') call = { call: 'RequestPlaytimeDialog', args: ['manual'] };
	else if ((match = /^action:screenshot:(.+)$/.exec(fallback))) call = { call: 'Media.Screenshot', args: [match[1]] };
	else if ((match = /^action:clip:(.+)$/.exec(fallback))) call = { call: 'Media.Clip', args: [match[1]] };
	else if ((match = /^steam:\/\/friends\/message\/(.*)$/.exec(fallback))) call = { call: 'ShowFriendChatDialog', args: [match[1]] };
	else if ((match = /^steam:\/\/openurl\/(.*)$/.exec(fallback))) call = { call: 'SteamWeb', args: [match[1]] };
	else if ((match = /^steam:\/\/nav\/games\/details\/(\d+)$/.exec(fallback))) call = { call: 'App', args: [Number(match[1])] };
	else if (fallback === 'steam://settings/system') call = { call: 'Settings', args: ['System'] };
	else if (fallback === 'steam://settings/controller') call = { call: 'Settings', args: ['Controller'] };
	else if (EXECUTABLE_STEAM_URL.test(fallback)) call = { call: 'ExecuteSteamURL', args: [fallback] };
	// A server body link was passed through raw; it is what SteamWeb now gets.
	else if (fallback.startsWith('steam://')) call = { call: 'SteamWeb', args: [fallback] };
	return validNavCall(call) ? call : null;
}

function validEnvelope(value: unknown): ClickEnvelope | null {
	if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
	const item = value as Record<string, unknown>;
	if (
		typeof item.token !== 'string' ||
		!TOKEN.test(item.token) ||
		typeof item.captureAppId !== 'number' ||
		!Number.isSafeInteger(item.captureAppId) ||
		item.captureAppId < 0 ||
		(item.focus !== 'chat' && item.focus !== 'main')
	) {
		return null;
	}
	const envelope = (call: NavCall | null): ClickEnvelope =>
		({ v: 2, token: item.token as string, captureAppId: item.captureAppId as number, call, focus: item.focus as FocusKind });
	if (item.v === 2) return item.call === null ? envelope(null) : validNavCall(item.call) ? envelope(item.call) : null;
	// Version 1 carried a string; a malformed one still refuses the envelope.
	if (item.v !== 1) return null;
	if (item.fallback === null) return envelope(null);
	if (typeof item.fallback !== 'string' || item.fallback.length > 4096 || UNSAFE_ROUTE_CHARACTER.test(item.fallback)) return null;
	return envelope(legacyCall(item.fallback));
}

function bytesToBase64(bytes: Uint8Array): string {
	let binary = '';
	for (const byte of bytes) binary += String.fromCharCode(byte);
	return btoa(binary);
}

function base64ToBytes(value: string): Uint8Array {
	const padded = value.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (value.length % 4)) % 4);
	const binary = atob(padded);
	return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

export function newClickToken(): string {
	const bytes = new Uint8Array(16);
	crypto.getRandomValues(bytes);
	return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export function encodeClickEnvelope(value: unknown): string {
	const bytes = new TextEncoder().encode(JSON.stringify(value));
	return bytesToBase64(bytes).replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
}

/** The URL the OS action launches; both helpers pass it through unchanged. */
export function steamNotificationUrl(encoded: string): string {
	if (!ENCODED.test(encoded) || encoded.length > MAX_ENCODED_ENVELOPE) return '';
	return `steam://${STEAM_URL_SECTION}/${STEAM_URL_RESOURCE}/${encoded}`;
}

export function decodeClickEnvelope(encoded: string): ClickEnvelope | null {
	try {
		if (
			typeof encoded !== 'string' ||
			encoded.length === 0 ||
			encoded.length > MAX_ENCODED_ENVELOPE ||
			!ENCODED.test(encoded)
		) {
			return null;
		}
		return validEnvelope(JSON.parse(new TextDecoder().decode(base64ToBytes(encoded))));
	} catch {
		return null;
	}
}

export function clickEnvelopeFromSteamUrl(url: string): ClickEnvelope | null {
	const match = new RegExp(
		`^steam:\\/{1,2}${STEAM_URL_SECTION}\\/${STEAM_URL_RESOURCE}\/([A-Za-z0-9_-]+)\\/?$`,
	).exec(String(url).trim());
	return match ? decodeClickEnvelope(match[1]) : null;
}

export type DeliveryMode = 'replay' | 'fallback' | 'none';

/** `replayed` already means the handler ran on its own capture surface. */
export function deliveryMode(envelope: ClickEnvelope, replayed: boolean): DeliveryMode {
	if (replayed) return 'replay';
	return envelope.call ? 'fallback' : 'none';
}

/** Steam's chat-window notification types, by name so a renumbering cannot drift. */
const CHAT_TYPES = new Set(['FriendInGame', 'FriendOnline', 'FriendMessage', 'GroupChatMessage', 'IncomingVoiceChat']);

export function focusKindFor(type: number | undefined, call: NavCall | null): FocusKind {
	if (type !== undefined && CHAT_TYPES.has(NOTIFICATION_TYPE_NAMES[type])) return 'chat';
	return call?.call === 'ShowFriendChatDialog' ? 'chat' : 'main';
}

/** The friend a chat call addresses, for platform focus; null for every other call. */
export function chatSteamId(call: NavCall | null): string | null {
	return call?.call === 'ShowFriendChatDialog' ? call.args[0] : null;
}
