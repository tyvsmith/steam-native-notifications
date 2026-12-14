// Exercise the Millennium-free click, decode, and chooser subgraph.


import { expect, test } from 'bun:test';
import * as notificationModule from '../frontend/notification';
import * as chooseModule from '../frontend/choose';
import * as clickModule from '../frontend/click';
import * as toastModule from '../frontend/toast';
import * as toasttextModule from '../frontend/toasttext';

// Fixtures feed deliberately malformed shapes; the modules are untyped here.
const notification: any = notificationModule;
const choose: any = chooseModule;
const toasttext: any = toasttextModule;

function check(what: string, ok: unknown, detail?: string): void {
	test(what, () => { if (!ok) throw new Error(detail ?? what); });
}
function is(what: string, got: unknown, want: unknown): void {
	test(what, () => { expect(got).toBe(want as any); });
}

// --- millennium-free boundary ----------------------------------------------

// This file imports notification, choose, fiber (through notification), click
// and toasttext with no 'millennium' module available, so a module that grows
// a millennium import, direct or indirect, fails this suite at load.

// --- durable click envelope ------------------------------------------------

const click: any = clickModule;
const toast: any = toastModule;
{
	const token = '00112233445566778899aabbccddeeff';
	const envelope = {
		v: 2,
		token,
		captureAppId: 0,
		call: { call: 'ShowFriendChatDialog', args: ['76561198000000000'] },
		focus: 'chat',
	};
	const encoded = click.encodeClickEnvelope(envelope);
	is('click envelope round trips', JSON.stringify(click.decodeClickEnvelope(encoded)), JSON.stringify(envelope));
	is('canonical notification URL round trips',
		JSON.stringify(click.clickEnvelopeFromSteamUrl(`steam://steam-native-notifications/notification/${encoded}`)), JSON.stringify(envelope));
	is('canonical single-slash URL round trips',
		JSON.stringify(click.clickEnvelopeFromSteamUrl(`steam:/steam-native-notifications/notification/${encoded}/`)), JSON.stringify(envelope));
	is('canonical URL formats once',
		click.steamNotificationUrl(encoded), `steam://steam-native-notifications/notification/${encoded}`);
	is('legacy snn URL is refused',
		click.clickEnvelopeFromSteamUrl(`steam://snn/click/${encoded}`), null);

	is('desktop toast captures appid 0', toast.captureAppIdFromToastName('notificationtoasts_10000_desktop'), 0);
	is('Millennium desktop toast captures appid 0',
		toast.captureAppIdFromToastName('notificationtoasts_undefined_desktop'), 0);
	is('future desktop toast identities do not block replay',
		toast.captureAppIdFromToastName('notificationtoasts_future-format_desktop'), 0);
	is('overlay toast captures its appid', toast.captureAppIdFromToastName('notificationtoasts_uid570-10001'), 570);
	is('another real overlay toast form captures its appid',
		toast.captureAppIdFromToastName('notificationtoasts_uid553850-10002'), 553850);
	is('future overlay toast identities do not block replay',
		toast.captureAppIdFromToastName('notificationtoasts_uid570-future-format'), 570);
	for (const name of [
		'notificationtoasts_',
		'notificationtoasts_vr',
		'notificationtoasts_10000',
		'notificationtoasts_10000_desktop_extra',
		'notificationtoasts_10000_desktop\n',
		'notificationtoasts_uidbogus-10001',
		'notificationtoasts_uid570-',
		'notificationtoasts_uid570-42_desktop',
		'notificationtoasts_uid570-10001\n',
		'notificationtoasts_uid0-10001',
		'notificationtoasts_uid-570-10001',
		'notificationtoasts_uid4294967296-10001',
	]) {
		is(`unconfirmed toast surface is rejected: ${name}`, toast.captureAppIdFromToastName(name), null);
	}
	is('unknown popup is rejected', toast.captureAppIdFromToastName('SP Desktop'), null);
	is('a replayed handler is the delivery', click.deliveryMode(envelope, true), 'replay');
	is('no replay chooses the fallback', click.deliveryMode(envelope, false), 'fallback');
	is('no replay and no fallback does nothing', click.deliveryMode({ ...envelope, call: null }, false), 'none');

	// Version-1 envelopes in daemon history carry the old route strings; each
	// maps to the call that route stood for (docs/steam-routing.md).
	const legacy = (fallback: string | null) => click.decodeClickEnvelope(click.encodeClickEnvelope({ v: 1, token, captureAppId: 0, fallback, focus: 'main' }))?.call;
	for (const [route, want] of [
		['steam://friends/message/76561198000000000', { call: 'ShowFriendChatDialog', args: ['76561198000000000'] }],
		['steam://openurl/https://steamcommunity.com/x', { call: 'SteamWeb', args: ['https://steamcommunity.com/x'] }],
		['steam://nav/games/details/570', { call: 'App', args: [570] }],
		['steam://settings/system', { call: 'Settings', args: ['System'] }],
		['steam://settings/controller', { call: 'Settings', args: ['Controller'] }],
		['steam://open/main', { call: 'ExecuteSteamURL', args: ['steam://open/main'] }],
		['steam://millennium/settings/updates', { call: 'ExecuteSteamURL', args: ['steam://millennium/settings/updates'] }],
		['action:media', { call: 'Media.Grid', args: [] }],
		['action:screenshot:abc', { call: 'Media.Screenshot', args: ['abc'] }],
		['action:clip:clip_1', { call: 'Media.Clip', args: ['clip_1'] }],
		['action:requestplaytime', { call: 'RequestPlaytimeDialog', args: ['manual'] }],
		['steam://store/570', { call: 'SteamWeb', args: ['steam://store/570'] }],
		['action:chatroom:7:8', null],
		['steam://flushconfig', null],
		['steam://millennium/../x', null],
		['steam://settings/account', null],
		['steam://openurl/file:///etc/passwd', null],
		[null, null],
	] as const) {
		test(`version-1 fallback ${route} decodes to ${JSON.stringify(want)}`, () => { expect(legacy(route)).toEqual(want as any); });
	}

	is('friend messages focus chat', click.focusKindFor(8, envelope.call), 'chat');
	is('friend calls focus chat', click.focusKindFor(999, envelope.call), 'chat');
	is('group chat focuses chat without a call', click.focusKindFor(9, null), 'chat');
	is('achievements focus the main window', click.focusKindFor(5, { call: 'SteamWeb', args: ['https://steamcommunity.com/x'] }), 'main');

	const oversized = { call: 'SteamWeb', args: [`https://store.steampowered.com/${'a'.repeat(5000)}`] };
	const built = click.clickUrlFor(token, 0, oversized, 6);
	is('an invalid generated call is named for the log', built.dropped, 'SteamWeb');
	is('an invalid generated call keeps the replay token',
		JSON.stringify(click.clickEnvelopeFromSteamUrl(built.url)), JSON.stringify({ v: 2, token, captureAppId: 0, call: null, focus: 'main' }));

	const tokenA = click.newClickToken();
	const tokenB = click.newClickToken();
	check('random click token is 128-bit hex', /^[a-f0-9]{32}$/.test(tokenA), tokenA);
	check('random click tokens do not reuse popup identity', tokenA !== tokenB);

	for (const bad of [
		'',
		'not-base64',
		click.encodeClickEnvelope({ ...envelope, v: 3 }),
		click.encodeClickEnvelope({ ...envelope, token: 'notificationtoasts_10000_desktop' }),
		click.encodeClickEnvelope({ ...envelope, captureAppId: -1 }),
		// Only allowlisted calls with their exact argument shapes.
		click.encodeClickEnvelope({ ...envelope, call: { call: 'Chat', args: [] } }),
		click.encodeClickEnvelope({ ...envelope, call: { call: 'constructor', args: [] } }),
		click.encodeClickEnvelope({ ...envelope, call: { call: 'Settings', args: ['Account'] } }),
		click.encodeClickEnvelope({ ...envelope, call: { call: 'App', args: ['570'] } }),
		click.encodeClickEnvelope({ ...envelope, call: { call: 'App', args: [0] } }),
		click.encodeClickEnvelope({ ...envelope, call: { call: 'App', args: [4294967296] } }),
		// The URL policy: SteamWeb and ExecuteSteamURL take only observed destinations.
		click.encodeClickEnvelope({ ...envelope, call: { call: 'SteamWeb', args: ['steam://flushconfig'] } }),
		click.encodeClickEnvelope({ ...envelope, call: { call: 'SteamWeb', args: ['steam://millennium/settings/updates'] } }),
		click.encodeClickEnvelope({ ...envelope, call: { call: 'ExecuteSteamURL', args: ['steam://nav/games/details/570'] } }),
		click.encodeClickEnvelope({ ...envelope, call: { call: 'ExecuteSteamURL', args: ['steam://open/console'] } }),
		click.encodeClickEnvelope({ ...envelope, call: { call: 'SteamWeb', args: ['file:///etc/passwd'] } }),
		click.encodeClickEnvelope({ ...envelope, call: { call: 'SteamWeb', args: ['https://a.example/', 'extra'] } }),
		click.encodeClickEnvelope({ ...envelope, call: { call: 'ExecuteSteamURL', args: ['steam://millennium/settings/\u00a0updates'] } }),
		click.encodeClickEnvelope({ ...envelope, call: { call: 'ExecuteSteamURL', args: [`steam://millennium/${'😀'.repeat(1990)}`] } }),
		click.encodeClickEnvelope({ ...envelope, call: { call: 'App', args: [570], extra: 1 } }),
		click.encodeClickEnvelope({ ...envelope, focus: 'other' }),
	]) {
		is(`malformed click envelope is refused: ${JSON.stringify(bad).slice(0, 50)}`, click.decodeClickEnvelope(bad), null);
	}
	is('old toast-name replay URL is refused',
		click.clickEnvelopeFromSteamUrl('steam://snn/replay/notificationtoasts_10000_desktop'), null);
}

// --- notificationFromToast -------------------------------------------------

// The real input is a popup window whose React tree carries Steam's decoded
// notification; these fixtures fake just the surfaces it reads -- an element
// list with a __reactFiber key and a fiber chain -- with plain objects.
function fiberChain(props: unknown, depth: number): any {
	let fiber: any = { memoizedProps: { notification: props } };
	for (let i = 0; i < depth; i++) fiber = { memoizedProps: {}, return: fiber };
	return fiber;
}
function toastWindow(fiber: unknown): any {
	const el = fiber ? { __reactFiber$test: fiber } : {};
	return { document: { querySelectorAll: () => [el] } };
}

const clientArray = [570, 'x'];

const client = notification.notificationFromToast(
	toastWindow(fiberChain({ eType: 1, eSource: 1, data: { array: clientArray } }, 0)),
);
check('client toast decodes', client !== null && client.source === 'client', JSON.stringify(client));
if (client?.source === 'client') {
	is('client toast carries the type', client.type, 1);
	is('client toast decodes appid by field number', client.fields.appid, 570);
}

const srv = notification.notificationFromToast(
	toastWindow(fiberChain(
		{ eType: 27, eSource: 2, data: { type: 9, item: { body_data: '{"tradeofferid":"55"}' }, url: 'x/y' } }, 0,
	)),
);
check('server toast decodes', srv !== null && srv.source === 'server', JSON.stringify(srv));
if (srv?.source === 'server') {
	is('server toast carries the type', srv.type, 27);
	is('server toast carries the rollup type', srv.server.type, 9);
	is('server toast parses body_data', srv.server.body?.tradeofferid, '55');
	is('server toast carries the url', srv.server.url, 'x/y');
}

const badBody = notification.notificationFromToast(
	toastWindow(fiberChain({ eType: 27, eSource: 2, data: { type: 9, item: { body_data: 'not json' } } }, 0)),
);
check('unparseable body_data decodes with body null',
	badBody?.source === 'server' && badBody.server.body === null, JSON.stringify(badBody));

const deep = notification.notificationFromToast(
	toastWindow(fiberChain({ eType: 1, eSource: 1, data: { array: clientArray } }, 2)),
);
check('notification found up the fiber.return chain',
	deep?.source === 'client' && deep.fields.appid === 570, JSON.stringify(deep));

const millenniumUpdate = notification.notificationFromToast(
	toastWindow(fiberChain({
		eType: 12,
		eSource: 1,
		millennium: true,
		data: {
			title: 'Updates Available!',
			body: 'Millennium found 1 available update',
			onClick: function wrappedAction() {},
		},
	}, 0)),
);
check('Millennium update toast carries its durable route',
	millenniumUpdate?.source === 'millennium' &&
		millenniumUpdate.fallback === 'steam://millennium/settings/updates',
	JSON.stringify(millenniumUpdate));

const millenniumSelfUpdate = notification.notificationFromToast(
	toastWindow(fiberChain({
		eType: 12,
		eSource: 1,
		millennium: true,
		data: {
			title: 'Millennium Update Available',
			body: 'A new version of Millennium is available! Click here to update.',
			onClick: function wrappedAction() {},
		},
	}, 0)),
);
check('Millennium self-update toast carries its durable route',
	millenniumSelfUpdate?.source === 'millennium' &&
		millenniumSelfUpdate.fallback === 'steam://millennium/settings/updates',
	JSON.stringify(millenniumSelfUpdate));

const millenniumUpdateTitles = [
	'Aggiornamenti disponibili!',
	'Aggiornamento di Millennium disponibile',
	'Atualizações disponíveis!',
	'Có cập nhật mới!',
	'Disponible actualización de Millennium',
	'Dostępne aktualizacje!',
	'Frissítések érhetők el!',
	'Güncellemeler Mevcut!',
	'Millennium Update Available',
	'Millennium-Update verfügbar',
	'Mises à jour disponibles !',
	'Pembaruan tersedia!',
	'Tillgängliga uppdateringar!',
	'Updates Available!',
	'Updates beschikbaar!',
	'Updates verfügbar!',
	'¡Actualizaciones Disponibles!',
	'¡Actualizaciones disponibles!',
	'Доступно обновление Millennium',
	'Доступны обновления!',
	'Доступні оновлення!',
	'アップデートが利用可能です！',
	'更新可用！',
	'有可用更新！',
	'업데이트 가능!',
];
for (const title of millenniumUpdateTitles) {
	const localized = notification.notificationFromToast(
		toastWindow(fiberChain({
			eType: 12,
			eSource: 1,
			millennium: true,
			data: { title, body: 'localized body', onClick() {} },
		}, 0)),
	);
	check(`localized Millennium update routes durably: ${title}`,
		localized?.source === 'millennium' &&
			localized.kind === 'MillenniumUpdate' &&
			localized.fallback === 'steam://millennium/settings/updates',
		JSON.stringify(localized));
}

const millenniumActivation = notification.notificationFromToast(
	toastWindow(fiberChain({
		eType: 12,
		eSource: 1,
		millennium: true,
		data: {
			title: 'Plugin action',
			body: 'Open the sidebar',
			onClick() {},
			activationUrl: 'steam://millennium/sidebar',
		},
	}, 0)),
);
check('an explicit Millennium activation URL becomes the durable route',
	millenniumActivation?.source === 'millennium' &&
		millenniumActivation.kind === 'MillenniumAction' &&
		millenniumActivation.fallback === 'steam://millennium/sidebar',
	JSON.stringify(millenniumActivation));

const millenniumActivationWithoutCallback = notification.notificationFromToast(
	toastWindow(fiberChain({
		eType: 12,
		eSource: 1,
		millennium: true,
		data: {
			title: 'Plugin action',
			body: 'Open the sidebar',
			activationUrl: 'steam://millennium/sidebar',
		},
	}, 0)),
);
check('an explicit Millennium activation URL does not require a live callback',
	millenniumActivationWithoutCallback?.source === 'millennium' &&
		millenniumActivationWithoutCallback.kind === 'MillenniumAction' &&
		millenniumActivationWithoutCallback.fallback === 'steam://millennium/sidebar',
	JSON.stringify(millenniumActivationWithoutCallback));

const unsafeMillenniumActivation = notification.notificationFromToast(
	toastWindow(fiberChain({
		eType: 12,
		eSource: 1,
		millennium: true,
		data: { title: 'Plugin action', body: 'Open a page', onClick() {}, activationUrl: 'https://example.com' },
	}, 0)),
);
check('a non-Steam Millennium activation URL uses only the neutral fallback',
	unsafeMillenniumActivation?.source === 'millennium' &&
		unsafeMillenniumActivation.kind === 'MillenniumUnknown' &&
		unsafeMillenniumActivation.fallback === 'steam://open/main',
	JSON.stringify(unsafeMillenniumActivation));

for (const activationUrl of [
	'steam://millennium/settings/\u00a0updates',
	`steam://millennium/${'😀'.repeat(1990)}`,
]) {
	const invalidActivation = notification.notificationFromToast(
		toastWindow(fiberChain({
			eType: 12,
			eSource: 1,
			millennium: true,
			data: { title: 'Plugin action', body: 'Open a page', activationUrl },
		}, 0)),
	);
	check('an unsafe or oversized Millennium activation URL uses the neutral fallback',
		invalidActivation?.source === 'millennium' &&
			invalidActivation.kind === 'MillenniumUnknown' &&
			invalidActivation.fallback === 'steam://open/main',
		JSON.stringify(invalidActivation));
}

const localizedWithoutCallback = notification.notificationFromToast(
	toastWindow(fiberChain({
		eType: 12,
		eSource: 1,
		millennium: true,
		data: { title: '更新可用！', body: 'localized body' },
	}, 0)),
);
check('a localized Millennium update title without a callback remains unknown',
	localizedWithoutCallback?.source === 'millennium' &&
		localizedWithoutCallback.kind === 'MillenniumUnknown' &&
		localizedWithoutCallback.fallback === 'steam://open/main',
	JSON.stringify(localizedWithoutCallback));

const millenniumUnknown = notification.notificationFromToast(
	toastWindow(fiberChain({ eType: 12, eSource: 1, millennium: true, data: { onClick() {} } }, 0)),
);
check('unknown Millennium toast carries only the general Steam fallback',
	millenniumUnknown?.source === 'millennium' &&
		millenniumUnknown.fallback === 'steam://open/main',
	JSON.stringify(millenniumUnknown));

is('a window with no fiber yields null', notification.notificationFromToast(toastWindow(null)), null);

const localizedText = toasttext.splitToastText('更新可用！\nMillennium 找到了 1 个可用的插件');
check('rendered localized toast text is reused without translation',
	localizedText.title === '更新可用！' && localizedText.body === 'Millennium 找到了 1 个可用的插件');

// --- chooseHandler ---------------------------------------------------------

// Which stashed handler a click may invoke. The fixtures mirror live dumps
// (docs/decisions/click-replay.md): Steam drills the same function object
// down the wrapper chain, so proof is identity, never position.
function cand(prop: string, depth: number, fn: unknown): any {
	return { prop, depth, fn, fnName: '', snippet: '' };
}
const activate = () => {};
const wrapper = () => {}; // the drilled body click: activate + dismissal
const accept = () => {}; // an inner button: its own function, ACTS on invoke

// The SystemUpdate shape: one function drilled through every level.
const drilledSame = [cand('onActivate', 10, activate), cand('onActivate', 11, activate),
	cand('onActivate', 12, activate), cand('onClick', 14, activate)];
is('twin: fully drilled handler picks the DOM click',
	choose.chooseHandler(drilledSame)?.chosen.depth, 14);
is('twin: fully drilled handler reports twin', choose.chooseHandler(drilledSame)?.how, 'twin');

// The FriendMessage shape: bare activate above, wrapper drilled to the DOM.
const drilledWrapper = [cand('onActivate', 10, activate), cand('onActivate', 11, wrapper),
	cand('onClick', 13, wrapper)];
is('twin: wrapper chain picks the DOM click, not the bare activate',
	choose.chooseHandler(drilledWrapper)?.chosen.depth, 13);

// A voice-chat-like shape: an inner button deeper than the body click must
// never win -- its function twins no onActivate.
const withButton = [...drilledWrapper, cand('onClick', 15, accept)];
is('twin: an inner button deeper than the body click never wins',
	choose.chooseHandler(withButton)?.chosen.fn, wrapper);

// Sole: one distinct function with no onActivate twin is unambiguous.
is('sole: a single onClick with no activate is chosen',
	choose.chooseHandler([cand('onClick', 5, activate)])?.how, 'sole');
is('sole: one function at several depths picks the deepest',
	choose.chooseHandler([cand('onClick', 5, activate), cand('onClick', 8, activate)])?.chosen.depth, 8);

// Refusals: ambiguity without proof stays unclickable.
is('refuse: distinct handlers with no twin choose nothing',
	choose.chooseHandler([cand('onActivate', 10, activate), cand('onClick', 12, accept)]), null);
is('refuse: an onActivate deeper than the onClick is no twin',
	choose.chooseHandler([cand('onClick', 10, wrapper), cand('onActivate', 12, wrapper), cand('onClick', 13, accept)]), null);
is('refuse: an empty candidate list chooses nothing', choose.chooseHandler([]), null);

