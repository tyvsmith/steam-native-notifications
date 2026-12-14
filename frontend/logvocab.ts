/**
 * The plugin log's observability contract, with no 'millennium' import so the
 * dev tools can load it. tools/capture greps plugin.log with LOG; producers
 * (the frontend, backend/main.lua, tools/notify-action, notify-action.ps1)
 * write these prefixes verbatim. tools/snn.test.ts reads the producers and
 * fails when a prefix here is no longer written by any of them.
 */

// The frontend's verdict on its notification hook, written once per real
// start, so the newest one dates the running frontend.
const HOOK = ['hook installed', 'hook failed', 'g_PopupManager never appeared'];

// The startup-phase lines every producer writes: the frontend's hook verdict
// and steam:// registration, and the backend's verdict on the delivery helper
// it materializes at load. Each helper alternative quotes its producer rather
// than matching the bare word, so the per-click `focus: helper failed:` line
// tools/notify-action.ps1 writes stays in the notification section where it
// belongs.
const STARTUP = [
	...HOOK,
	'helper: ', // the installed path
	'helper install FAILED',
	'helper unavailable: ', // the host lacks a delivery tool
	'helper -Setup could not run',
	'CreateProcessW failed for the Windows helper',
	'notifications will not be delivered', // the macOS verdict
	'steam-url: registered',
];

// What one notification did, from the frontend's read of Steam's toast to the
// platform's answer: the delivery path, the click path, and every way either
// end reports a notification it could not deliver.
const NOTIFICATION = [
	'from-toast ',
	'toast .* -> ',
	'left open: ',
	'could not dismiss ',
	'dev-fire',
	'replay: candidates',
	'replay: invoke',
	'click-bridge',
	'navigator: ',
	'steam-url: click',
	'steam-url: ignored',
	'focus:',
	'notification dropped',
	'toast delivery failed:',
	'notification platform unavailable',
	'delivery suppressed during platform back-off',
];

/**
 * The alternatives LOG is built from, one per producer line. Every entry is
 * text a producer writes verbatim, except `toast .* -> `, whose `.*` stands
 * for the toast name: tools/snn.test.ts reads the producers and fails when an
 * entry no longer occurs in any of them, so a renamed prefix breaks the
 * suite instead of blinding tools/capture.
 */
export const LOG_PREFIXES = {
	hook: HOOK,
	startup: STARTUP,
	notification: NOTIFICATION,
} as const;

/**
 * The prefixes the tools read, from the frontend and the lines
 * backend/main.lua and tools/notify-action.ps1 write on the same surfaces. Case-sensitive
 * throughout: a renamed prefix must read as "nothing logged", never as a
 * stale answer.
 */
export const LOG = {
	hook: new RegExp(HOOK.join('|')),
	startup: new RegExp(STARTUP.join('|')),
	notification: new RegExp(NOTIFICATION.join('|')),
} as const;
