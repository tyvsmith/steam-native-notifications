import { validSteamWebUrl, type NavCall } from './click';
import { resolveUrl } from './urlstore';
import { myProfilePath } from './identity';
import { NOTIFICATION_TYPE_NAMES } from './generated/notifications';

export const DEFAULT_STEAM_ROUTE = 'steam://open/main';
export const MILLENNIUM_UPDATES_ROUTE = 'steam://millennium/settings/updates';

/**
 * The call a notification's click should make once exact replay is gone, or
 * null when Steam's own toast click does nothing this plugin can reproduce.
 *
 * Every rule is the call the type's toast handler in Steam's shipped UI bundle
 * makes on its navigator (or FriendsUI, for chat); the per-type inventory with
 * the minified component names lives in docs/steam-routing.md. Do not add a
 * rule without a row there.
 *
 * Identity is read from Steam at each call (identity.ts); URL templates are
 * module state loaded once at startup (urlstore.ts). A rule that needs
 * either and finds it missing returns null rather than a broken URL.
 */

export type PbValue = number | bigint | string;

/**
 * `SteamWeb(url)` on the clicked surface's navigator: what Steam's web-bound
 * toasts call (`Rk`/`Bk` -> `Dk().SteamWeb`). Steam's desktop navigator runs a
 * steam:// argument as a Steam URL and opens anything else as a page; only
 * http(s) and the observed steam:// destinations qualify (click.ts).
 */
function steamWeb(url: string | null | undefined): NavCall | null {
	if (!validSteamWebUrl(url)) return null;
	return { call: 'SteamWeb', args: [url] };
}

/** Steam's own URL executor, on the desktop: the neutral destination and Millennium's routes. */
export function steamUrlCall(url: string): NavCall {
	return { call: 'ExecuteSteamURL', args: [url] };
}

/**
 * Some templates address the signed-in user with a `%mystuff%` placeholder
 * (SteamIDAchievementsPage arrives as
 * `https://steamcommunity.com/%mystuff%/stats/appid/%p1%/achievements/`).
 * Steam's JS ResolveURL only substitutes %pN%, so the alias resolves later in
 * the logged-in client; from outside, `profiles/<steamid64>` is the same
 * prefix -- verified: that form 302s to the canonical achievements page.
 * Without an identity the route is dropped rather than emitted broken.
 */
function fillMyStuff(url: string | null): string | null {
	if (!url) return null;
	if (!url.includes('%mystuff%')) return url;
	const my = myProfilePath();
	return my ? url.replace('%mystuff%', my) : null;
}

function chatWith(person: PbValue | undefined): NavCall | null {
	const steamid = typeof person === 'bigint' ? person.toString() : person;
	return typeof steamid === 'string' && /^\d{17}$/.test(steamid) ? { call: 'ShowFriendChatDialog', args: [steamid] } : null;
}

function app(appid: PbValue | undefined): NavCall | null {
	return typeof appid === 'number' && Number.isInteger(appid) && appid > 0 ? { call: 'App', args: [appid] } : null;
}

const MEDIA_ID = /^[A-Za-z0-9_.-]{1,128}$/;

/** Media.Screenshot/Clip({state:{id}}); the media grid when the id is missing. */
function media(kind: 'Media.Screenshot' | 'Media.Clip', id: unknown): NavCall {
	return typeof id === 'string' && MEDIA_ID.test(id) ? { call: kind, args: [id] } : { call: 'Media.Grid', args: [] };
}

/**
 * The signed-in user's pending-invites page. Two clicks land here by Steam's
 * own routing -- the client FriendInviteRollup toast and the server FriendInvite
 * toast (docs/steam-routing.md, both catalog rows) -- so the shared destination
 * is deliberate, not copy-paste.
 */
function pendingInvitesUrl(): string | null {
	const community = resolveUrl('CommunityFrontPage');
	const my = myProfilePath();
	return community && my ? `${community}${my}/friends/pending` : null;
}

/**
 * Client-sourced notifications, fields decoded via the schema. Component
 * names are the toast components the master dispatch (`dNi`) returns.
 */
export function clientCall(type: number, fields: Record<string, PbValue>): NavCall | null {
	switch (type) {
		// Dk().App(appid): DownloadCompleted `Jji` (observed: switches the
		// library to that game), CloudSyncFailure `Yji`, CloudSyncConflict `Xji`.
		// The in-game overlay navigator's App is an empty function.
		case 1:
		case 15:
		case 16:
			return app(fields.appid);

		// jF.ShowFriendChatDialog(instance, steamid) through `d4`: FriendInGame
		// `$ji`, FriendOnline `eMi`, FriendMessage `vMi`, IncomingVoiceChat `tMi`.
		// A voice request opens the chat without accepting the call.
		case 3:
		case 4:
		case 8:
		case 17:
			return chatWith(fields.steamid);

		// Achievement `nMi`: Rk("SteamIDAchievementsPage", appid) ->
		// SteamWeb(ResolveURL(...)). The template is Steam's, fetched at
		// startup; %p1% and the %mystuff% alias are the only substitutions.
		case 5: {
			const appid = fields.appid;
			if (typeof appid !== 'number' || appid <= 0) return null;
			return steamWeb(fillMyStuff(resolveUrl('SteamIDAchievementsPage', appid)));
		}

		// SystemUpdate `mMi`: Settings("System"). HardwareUpdateAvailable `gMi`:
		// Settings("Controller"), or "System" in Big Picture (the bridge applies
		// that per navigator).
		case 7:
			return { call: 'Settings', args: ['System'] };
		case 61:
			return { call: 'Settings', args: ['Controller'] };

		// GroupChatMessage `yMi`: ShowChatRoomGroupDialog with the toast's own
		// browserInfo, which does not survive the session. Exact replay only.
		case 9:
			return null;

		// FriendInviteRollup `bMi`: ShowInvitesDialog, a gamepad route with no
		// desktop equivalent; the pending-invites page is where Steam's server
		// FriendInvite toast (`WMi`) sends the desktop click.
		case 10:
			return steamWeb(pendingInvitesUrl());

		// Screenshot `qji`: Media.Screenshot({state:{id: screenshot_handle}}).
		case 14:
			return media('Media.Screenshot', fields.screenshot_handle);

		// PlaytimeWarning `UMi`: RequestPlaytimeDialog("manual").
		case 45:
			return { call: 'RequestPlaytimeDialog', args: ['manual'] };

		// GameRecordingStop `rNi`, GameRecordingInstantClip `iNi`:
		// Media.Clip({state:{id: clip_id}}).
		case 56:
		case 58:
			return media('Media.Clip', fields.clip_id);

		// Everything else is a dismiss-only toast, an explicit no-op, or a
		// modal this plugin cannot reproduce. A type absent from the generated
		// schema is newer than the catalog; opening Steam is the only destination
		// that does not guess what that notification meant.
		default:
			return NOTIFICATION_TYPE_NAMES[type] ? null : steamUrlCall(DEFAULT_STEAM_ROUTE);
	}
}

/** The rollup Steam attaches for server-sourced notifications (eSource=2). */
export interface ServerNotification {
	/** ESteamNotificationType, from data.type. */
	type: number;
	/** Parsed item.body_data, or null when it did not parse. */
	body: Record<string, unknown> | null;
	/** The rollup's own url field (Comment carries a community-relative path). */
	url?: string;
}

/**
 * Server-sourced notifications. Steam's own mapping is type -> URL from
 * body_data (the link registry `cki`, the family registry `dki` and the
 * component map `lNi`), opened with SteamWeb; these rules are that mapping,
 * with base URLs resolved from Steam's URL table and the user's own pages
 * addressed via identity.ts.
 *
 * Steam's registries mix addressing styles: gamenotifications and tradehistory
 * hang off `/my/`, trade offers off `/profiles/<id64>/`. Mirrored as-is; the
 * inconsistency is Valve's, do not "fix" it.
 */
export function serverCall(n: ServerNotification): NavCall | null {
	const community = resolveUrl('CommunityFrontPage');
	const store = resolveUrl('StoreFrontPage');
	const body = n.body ?? {};
	const my = myProfilePath();

	switch (n.type) {
		case 2: // Gift: ResolveURL("PendingGift")
			return steamWeb(fillMyStuff(resolveUrl('PendingGift')));

		case 3: // Comment: community + rollup url
			return typeof n.url === 'string' && n.url && community ? steamWeb(community + n.url) : null;

		case 4: // Item announcement: my inventory
			return community && my ? steamWeb(`${community}${my}/inventory`) : null;

		case 5: // Friend invite: my pending invites page
			return steamWeb(pendingInvitesUrl());

		case 6: // Major sale: the link Steam put in the body
		case 10: // General: likewise
			return steamWeb(typeof body.link === 'string' ? body.link : null);

		case 8: {
			// Wishlist: several apps -> wishlist filtered to them; one app ->
			// Steam prefers the app's store page, falling back to the wishlist
			// with ?appid= when app data is not loaded. The fallback is the
			// branch reproducible here.
			if (!store || !my) return null;
			const appids = Array.isArray(body.appids) ? body.appids : null;
			const count = typeof body.count === 'number' ? body.count : 0;
			if (count > 1 && appids?.length) {
				return steamWeb(`${store}wishlist/${my}/?wng=${appids.toString()}#sort=discount`);
			}
			const appid = typeof body.appid === 'number' ? `?appid=${body.appid}` : '';
			return steamWeb(`${store}wishlist/${my}/${appid}#sort=discount`);
		}

		case 9: // Trade offer: my trade offers page
			return community && my ? steamWeb(`${community}${my}/tradeoffers`) : null;

		case 11: {
			// Help request reply: the ticket's help wizard page
			const help = resolveUrl('HelpFrontPage');
			const ticket = typeof body.ticket === 'number' || typeof body.ticket === 'string' ? body.ticket : null;
			return help && ticket !== null ? steamWeb(`${help}wizard/HelpRequest/${ticket}`) : null;
		}

		case 12: // Async game (Steam Turn): my game notifications
			return community ? steamWeb(`${community}my/gamenotifications/`) : null;

		case 14: {
			// Moderator message: the specific message
			const msgid = typeof body.msgid === 'number' || typeof body.msgid === 'string' ? body.msgid : null;
			return community && msgid !== null ? steamWeb(`${community}my/moderatormessages/${msgid}`) : null;
		}

		case 16: {
			// Family invite: the join page for that family
			const familyid = typeof body.familyid === 'number' || typeof body.familyid === 'string' ? body.familyid : null;
			return store && familyid !== null
				? steamWeb(`${store}account/familymanagement/join?invitation=${familyid}`)
				: null;
		}

		case 17: {
			// Family purchase request: that request's cart page (`xqn`)
			const familyid = typeof body.familyid === 'number' || typeof body.familyid === 'string' ? body.familyid : null;
			const request = typeof body.request_id === 'number' || typeof body.request_id === 'string' ? body.request_id : null;
			return store && familyid !== null && request !== null
				? steamWeb(`${store}cart/purchaserequest/${familyid}/${request}`)
				: null;
		}

		// The other family/parental requests and responses land on the requests tab.
		case 15:
		case 18:
		case 19:
		case 20:
		case 21:
			return store ? steamWeb(`${store}account/familymanagement?tab=requests`) : null;

		case 28: {
			// Playtest invite: the gated-access page for that app
			const appid = typeof body.appid === 'number' ? body.appid : null;
			return store && appid ? steamWeb(`${store}account/gatedaccess?appid=${appid}`) : null;
		}

		case 29: // Trade reversal: my trade history
			return community ? steamWeb(`${community}my/tradehistory`) : null;

		case 24: // Clip downloaded `eNi`: Media.Clip({state:{id: body.clip_id}})
			return media('Media.Clip', body.clip_id);

		// RequestedGameAdded `BMi` calls App() only after Steam's package->app
		// lookup, which is not reachable here: nothing.
		case 22:
			return null;

		// A server type absent from the verified catalog gets only the neutral
		// Steam destination. Exact callback replay still runs first.
		default:
			return steamUrlCall(DEFAULT_STEAM_ROUTE);
	}
}
