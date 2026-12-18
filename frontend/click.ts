import { NOTIFICATION_TYPE_NAMES } from './generated/notifications';

export const STEAM_URL_SECTION = 'steam-native-notifications';
export const STEAM_URL_RESOURCE = 'notification';

export type FocusKind = 'chat' | 'main';

export interface ClickEnvelope {
	v: 1;
	token: string;
	/** 0 is the desktop surface; a positive value is the overlay appid. */
	captureAppId: number;
	/** The steam:// route the desktop runs once replay is gone; null means exact replay only. */
	fallback: string | null;
	/** Desktop window family: controls replay preparation and platform focus. */
	focus: FocusKind;
}

const TOKEN = /^[a-f0-9]{32}$/;
const ENCODED = /^[A-Za-z0-9_-]+$/;
const MAX_ENCODED_ENVELOPE = 8192;
const UNSAFE_ROUTE_CHARACTER = /[\p{White_Space}\p{Cc}\p{Cf}]/u;

/** A media item as Steam's desktop navigator opens it: `open/media/?item={"type":..,"id":..}`, URL-encoded. */
const MEDIA_ITEM = '%7B%22type%22%3A%22(?:screenshot|clip)%22%2C%22id%22%3A%22[A-Za-z0-9_.-]{1,128}%22%7D';

/**
 * The only steam:// routes a fallback may run: the shapes routes.ts generates
 * (docs/steam-routing.md), Millennium's own routes, and the steam:// body links
 * Steam's server notifications carry. Pages go through `openurl/` as http(s).
 */
const ROUTE = new RegExp(`^steam://(?:${[
	'open/main',
	// Navigation only: deeper settings paths enable or disable plugins and themes.
	'millennium/(?:sidebar|settings/[A-Za-z0-9_-]+)',
	'friends/message/\\d{17}',
	'nav/games/details/\\d{1,10}',
	'settings/(?:system|controller)',
	`open/media(?:/\\?item=${MEDIA_ITEM})?`,
	'open/apprunningcontrols',
	'store/\\d{1,10}/?',
	'openurl/https?://[A-Za-z0-9].*',
].join('|')})$`);

function fitsClickEnvelope(fallback: string): boolean {
	return (
		encodeClickEnvelope({ v: 1, token: '0'.repeat(32), captureAppId: 0xffffffff, fallback, focus: 'chat' }).length <=
		MAX_ENCODED_ENVELOPE
	);
}

/** A steam:// route the click bridge may run. */
export function validRoute(value: unknown): value is string {
	return (
		typeof value === 'string' &&
		value.length <= 4096 &&
		ROUTE.test(value) &&
		!UNSAFE_ROUTE_CHARACTER.test(value) &&
		fitsClickEnvelope(value)
	);
}

/** The canonical click URL for one capture; a route outside the allowlist is dropped, the replay token kept. */
export function clickUrlFor(
	token: string,
	captureAppId: number,
	route: string | null,
	type: number | undefined,
): { url: string; dropped: boolean } {
	const fallback = validRoute(route) ? route : null;
	const url = steamNotificationUrl(encodeClickEnvelope({ v: 1, token, captureAppId, fallback, focus: focusKindFor(type, fallback) }));
	return { url, dropped: route !== fallback };
}

const MEDIA_ID = /^[A-Za-z0-9_.-]{1,128}$/;

/**
 * The desktop navigator's Media.Screenshot/Clip open the named Media dialog as
 * `steam://open/media/?item=<json>`; without an id, the media grid.
 */
export function mediaRoute(type: 'screenshot' | 'clip', id: unknown): string {
	if (typeof id !== 'string' || !MEDIA_ID.test(id)) return 'steam://open/media';
	return `steam://open/media/?${new URLSearchParams({ item: JSON.stringify({ type, id }) })}`;
}

/**
 * Builds up to v0.2.0 carried overlay calls as `action:` tokens, and their
 * notifications outlive the restart that empties the replay stash. Group chat
 * stays replay-only.
 */
function legacyAction(value: unknown): string | null {
	const m = /^action:(?:(media|requestplaytime)|(screenshot|clip):([A-Za-z0-9_.-]{1,128}))$/.exec(String(value));
	if (!m) return null;
	if (m[1]) return m[1] === 'media' ? 'steam://open/media' : 'steam://open/main';
	return mediaRoute(m[2] as 'screenshot' | 'clip', m[3]);
}

function validEnvelope(value: unknown): ClickEnvelope | null {
	if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
	const item = value as Record<string, unknown>;
	if (
		item.v !== 1 ||
		typeof item.token !== 'string' ||
		!TOKEN.test(item.token) ||
		typeof item.captureAppId !== 'number' ||
		!Number.isSafeInteger(item.captureAppId) ||
		item.captureAppId < 0 ||
		(item.focus !== 'chat' && item.focus !== 'main') ||
		(item.fallback !== null && typeof item.fallback !== 'string')
	) {
		return null;
	}
	const route = legacyAction(item.fallback) ?? item.fallback;
	const fallback = validRoute(route) ? route : null;
	return { v: 1, token: item.token, captureAppId: item.captureAppId, fallback, focus: item.focus };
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

/** Steam's chat-window notification types, by name so a renumbering cannot drift. */
const CHAT_TYPES = new Set(['FriendInGame', 'FriendOnline', 'FriendMessage', 'GroupChatMessage', 'IncomingVoiceChat']);

export function focusKindFor(type: number | undefined, route: string | null): FocusKind {
	if (type !== undefined && CHAT_TYPES.has(NOTIFICATION_TYPE_NAMES[type])) return 'chat';
	return chatSteamId(route) ? 'chat' : 'main';
}

/** The friend a chat route addresses, for platform focus; null for every other route. */
export function chatSteamId(route: string | null): string | null {
	return /^steam:\/\/friends\/message\/(\d{17})$/.exec(route ?? '')?.[1] ?? null;
}
