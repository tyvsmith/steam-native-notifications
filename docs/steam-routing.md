# Steam's own notification routing

What Steam does when a notification toast is clicked, read out of the shipped
UI bundle rather than guessed. Every durable call this plugin emits cites a row
here.

Provenance: the catalogs, the navigator table and the chat call were re-read
2026-12-13 from `~/.local/share/Steam/steamui/chunk~5ad53110ba.js` (sha256
begins `8651aaf067e18358`, one minified line; search with `grep -a` or Python).
Minified identifiers (`dNi`, `gMi`, `Dk`, ...) change between Steam builds; the
*shape* of the code is what to re-find, and the strings quoted here are stable
search keys (`#HardwareUpdateNotification_Title`, `RequestPlaytimeDialog:`,
`type:\`desktopoverlay\``). Older sections cite module numbers and line
numbers from build 1787097529 (`chunk~2dcc5aaf7.js`, beautified); their claims
were not all re-checked.

## Architecture: two systems, keyed by `eSource`

The notification object Steam attaches to a toast's React tree carries
`eSource` (enum at module 60917: `k_Client = 1`, `k_Server = 2`).

- **Client notifications** (`eSource=1`) are the classic
  `EClientNotificationType` protobuf events. `data` is a decoded Closure
  message (values in `data.array`).
- **Server notifications** (`eSource=2`) are the web system from
  `steammessages_notifications.steamclient.proto`, added client-side in the
  June 2023 update. `data` is a rollup object:
  `{ type, item, rgunread, rgread, timestamp, url? }` where
  `item.body_data` is a JSON string. These arrive mapped onto a client
  `eType` via a 23-entry table (module 60917, `Z = new Map([...])`, line
  ~405835): Gift→GiftReceived, Item→ItemAnnouncement, FriendInvite→FriendInvite,
  Wishlist→Wishlist, TradeOffer→TradeOffer, AsyncGame→AsyncGame,
  General→General, Comment→Comment, HelpRequest→HelpRequest,
  MajorSale→MajorSale, ModeratorMsg→ModeratorMsg, and the family/parental,
  RequestedGameAdded, ClipDownloaded, PlaytestInvite, TradeReversal types.
  The client types GiftReceived(19), ItemAnnouncement(20) and FriendInvite(2)
  are explicitly no-ops when they arrive from the client ("This is a no-op due
  to overlap with Steam Notifications", module 60917 `OnNotification`).

There is **no single resolver field**. `fnNotificationResolved` is a dismissal
predicate: the toast animation loop polls it each frame and fades the toast out
when it returns true (module 48197, `t.m_notification.fnNotificationResolved()`
in the `Showing` state). It never routes anything.

Routing lives in the per-type React components. The master dispatch `dNi`
switches over the client `eType` and returns each type's toast component; a
server type maps through `w8` to the link registry `cki`, the family registry
`dki` or the component map `lNi`. Each component's `onActivate` bottoms out in
one call on the navigator its toast rendered with (`Dk()`, the React navigator
context, falling back to `ActiveWindowInstance.Navigator`), or in FriendsUI for
chat:

| call | what it is |
|---|---|
| `Dk().App(appid)` | library page for the game |
| `Dk().SteamWeb(url)` | a web page; `Rk(name, ...)` is `SteamWeb(ResolveURL(name, ...))`, `Bk(url)` is `SteamWeb(url)` |
| `Dk().Settings(page)` | Settings on that page |
| `Dk().Media.Screenshot/Clip({state:{id}})` | that Media item |
| `Dk().RequestPlaytimeDialog("manual")` | the playtime request dialog |
| `jF.ShowFriendChatDialog(instance, steamid)` | 1:1 chat (`d4`, with the window instance from `JM()`) |
| `jF.ShowChatRoomGroupDialog(browserInfo, group, chat)` | group chat dialog |
| `jF.ShowInvitesDialog(instance)` | `instance.Navigate(GamepadUI.Invites())`, a gamepad route |
| a modal or nothing | survey, firmware and info modals; dismiss-only or empty handlers |


## The URL store

`CURLStore` (module 87935, `B7`) fetches ~130 named URL templates from
`SteamClient.URL.GetSteamURLList([...names])` at startup;
`ResolveURL(name, ...params)` substitutes `%p1%`, `%p2%`… into the template.
All community/store/help base URLs Steam uses come from it
(`CommunityFrontPage`, `StoreFrontPage`, `HelpFrontPage`).

The `steam://url/<Name>/<params>` protocol handler (module 89748, entry
`["url", ...]`) does exactly `B7.ResolveURL(name, ...params)` then
`navigate.SteamWeb(resolved)` — so a `steam://url/` route is resolved by
Steam's own table at click time. `steam://openurl/<url>` goes straight to
`SteamWeb`. `SteamClient.URL.GetSteamURLList` is callable from this plugin's
frontend, which is how capture-time resolution stays Steam's own data.

Templates observed live on this machine (2026-08-27):
`CommunityFrontPage=https://steamcommunity.com/`,
`StoreFrontPage=https://store.steampowered.com/`,
`HelpFrontPage=https://help.steampowered.com/en/`,
`PendingGift=https://store.steampowered.com/gifts/`,
`SteamIDAchievementsPage=https://steamcommunity.com/%mystuff%/stats/appid/%p1%/achievements/`.
The `%mystuff%` placeholder is not `%pN%`-substituted and appears nowhere in
the steamui JS or the client binaries; it resolves in the logged-in client.
From outside, `profiles/<steamid64>` is the same prefix — verified:
`profiles/<id64>/stats/appid/<appid>/achievements/` 302s to the canonical
achievements page (`/id/<vanity>/stats/<game>?tab=achievements`, 200). The
plugin substitutes it that way.

## The navigator calls this plugin replays

A durable click runs the call Steam's handler would make, on the navigator of
the surface the click lands on. For a game that is
`window.SteamUIStore.WindowStore.GetOverlayInstance(appid, pid)` with the
focused overlay PID, as Steam's own focus test calls it
(`GetOverlayInstance(GetFocusedOverlayAppID(), GetFocusedOverlayPID())`);
PID 0 would match the newest overlay of the app. Its
`params.browserInfo.m_unAppID` and `m_unPID` must equal both; for the desktop it is
`WindowStore.MainWindowInstance`. `GetOverlayInstanceWithFallback` is not used:
it answers `n ?? this.MainWindowInstance`, which would move an in-game click
onto the desktop when the overlay is gone. `instance.Navigator` is the
navigator Steam's toasts rendered with there.
The envelope names the call and its arguments; `frontend/click.ts` allowlists
both. Each navigator kind implements the calls differently, and the plugin
leaves that to Steam:

| call | `desktop` (`tBi`) | `desktopoverlay` (`BBi`) | `gamepad` / `gamepadoverlay` (`Lxa`) |
|---|---|---|---|
| `App(appid)` | library page; `beforeNavigate` runs `EnsureMainWindowCreated` | **empty function** | library page |
| `SteamWeb(url)` | a `steam://` URL is set as `location.href`; anything else opens in the main window's browser (`GJr`) | `DesktopOverlay.AddWebPageRequest(url)` | GamepadUI SteamWeb route |
| `Settings(page)` | the settings dialog (`eBi`) | `DesktopOverlay.ShowSettings(page)` | Settings route |
| `Media.Grid/Screenshot/Clip` | `Media` named dialog | `DesktopOverlay.ShowMedia(...)` | Media route; `Grid` reads `e.state` unguarded, so it gets `{}` |
| `RequestPlaytimeDialog(mode)` | `fdn`: `Messaging.PostMessage("Parental", "PlaytimeExhausted", mode)` | modal `requestplaytime` on the activate-overlay store's dialog list | `fdn` |

So Steam's own in-game library-page click does nothing, and the plugin's does
nothing for the same reason. HardwareUpdateAvailable asks for `"System"`
instead of `"Controller"` in Big Picture (`gMi`: `useInGamepadUI() ?
Settings("System") : Settings("Controller")`); the bridge applies that when the
navigator's `type` is `gamepad` or `gamepadoverlay` (Steam's `O9`).

Chat is not a navigator call. `jF.ShowFriendChatDialog(instance, steamid)`
(search `ShowFriendChatDialog(e,t){let n=e.Navigator`) opens the Quick Access
menu for a gamepad navigator and otherwise runs
`FriendStore.GetFriend(account)?.OpenChatDialog(instance.params.browserInfo)`.
The plugin repeats the second branch on the surface instance and refuses Big
Picture: the Quick Access store is not reachable from here.

Two destinations are not Steam toast calls at all and run through
`SteamClient.URL.ExecuteSteamURL` on the desktop, whatever the surface:
`steam://open/main` for a type absent from the catalog, and Millennium's
`steam://millennium/...` routes. Nothing else is executable.

`SteamWeb` takes http(s) pages and only the steam:// destinations observed in
Steam's handlers and server body links: `steam://open/main`,
`steam://open/apprunningcontrols` (`fMi`) and `steam://store/<appid>`. A body
link outside that set routes nothing.

The activate-overlay store refuses requests unless `MainInstanceUIMode` is 7
(desktop) or 4 (Big Picture). Steam's toast handlers call the navigator
directly and never pass that gate, so the replayed calls do not apply it.

The main window is the main instance's `BrowserWindow`, else the popup Steam
names `SP Desktop` or, in Big Picture, `SP BPM`. When it was closed to the
tray, the desktop path first runs `steam://open/main` and waits for the
window. A desktop navigator call then waits for a usable navigator: after
recreation only the rebuilt one, since the old one is bound to the closed
window's router. A timeout refuses the click. URL execution and replay
preparation wait for the window only.

### Version-1 fallbacks

Envelopes written before the navigator calls carry a steam:// route or action
token. They remain in notification-daemon history, so `frontend/click.ts`
decodes them into the call each route stood for:

| version-1 fallback | call |
|---|---|
| `steam://friends/message/<steamid64>` | `ShowFriendChatDialog(<steamid64>)` |
| `steam://openurl/<url>` | `SteamWeb(<url>)` |
| `steam://nav/games/details/<appid>` | `App(<appid>)` |
| `steam://settings/system`, `steam://settings/controller` | `Settings("System")`, `Settings("Controller")` |
| `steam://open/main`, `steam://millennium/...` | `ExecuteSteamURL(<route>)` |
| another raw steam:// body link (server General/MajorSale), e.g. `steam://store/570` | `SteamWeb(<link>)`, within the SteamWeb policy |
| `action:media` | `Media.Grid` |
| `action:screenshot:<id>`, `action:clip:<id>` | `Media.Screenshot(<id>)`, `Media.Clip(<id>)` |
| `action:requestplaytime` | `RequestPlaytimeDialog("manual")` |
| `action:chatroom:...` and anything else | none; exact replay only |

The route forms were themselves the steam:// equivalents of these calls: the
desktop protocol handlers for `nav/games`, `openurl` and `settings` reach the
same library navigation, `SteamWeb` and settings opener, and
`friends/message` runs `ShowFriendChatDialog`.

Millennium commit `5cbebb86628767f365de987c451a2839afe153bc` marks synthetic
notifications with `millennium: true`. Its
[update service](https://github.com/SteamClientHomebrew/Millennium/blob/5cbebb86628767f365de987c451a2839afe153bc/src/typescript/frontend/utils/update-notification-service.tsx#L39-L63)
sends both built-in update toasts to `/millennium/settings/updates`, and its
[URL handler](https://github.com/SteamClientHomebrew/Millennium/blob/5cbebb86628767f365de987c451a2839afe153bc/src/typescript/frontend/utils/url-scheme-handler.ts#L91-L104)
registers the corresponding Steam URL. The plugin recognizes that literal in
an unwrapped callback or the update titles shipped for Millennium's 20 active
locales. That table classifies the route only: the displayed title and body are
copied from the painted toast. A bounded, whitespace/control-free lowercase
`steam://` `data.activationUrl` that fits the canonical envelope takes
precedence for forward compatibility. Millennium's current runtime supplies no
semantic toast ID or activation URL, so an otherwise unknown callback falls back only to
`steam://open/main`.

Unknown notifications are the deliberate exception to exact mirroring: their
captured callback still wins in the same session, but after its loss the plugin
opens Steam generally. Known Steam notifications whose observed click is inert
remain inert.

## Focus

Only the chat family raises a window: `friends/message` / `friends/joinchat`
hardcode `btakefocus: !0` into the `ShowFriendChatDialog` command
(→ `k_EWindowBringToFrontAndForceOS` in FriendsUI). Every other desktop
handler — `nav`, `openurl`, `url`, `settings`, the whole protocol table and
its dispatcher — contains no `BringToFront`; the one raise-on-navigate in the
codebase is the *gamepad* navigator's `beforeNavigate`, guarded by "no window
focused". Steam's desktop code never needed focus because its toasts are only
clickable while Steam is already focused.

`steam://open/main` invoked *externally* is not handled by the current client
(tested: no effect). From *inside* the client it works:
`SteamClient.URL.ExecuteSteamURL("steam://open/main")` creates the main window
when it is closed to the tray (verified 2026-08-29), and an existing main
window raises via its own popup's `SteamClient.Window.BringToFront` — the same
self-raise the launcher-activation path uses. That external activation path
(an argless `steam` invocation becomes `steam -foreground` for the running
instance) was this plugin's original raise mechanism and still works, but the
click path no longer uses it: every click is executed from inside the client
by the click bridge, which raises or creates the window itself.

## The overlay

Where a click lands depends on which surface the user occupies, and Steam
decides that itself: each toast renders in the user's current surface —
overlay-context popup names are `notificationtoasts_uid<appid>-<N>_uid<pid>`, desktop
ones `notificationtoasts_<N>_desktop` — and Steam's own click follows the same
decision (observed 2026-08-29, Helldivers 2: overlay-context clicks stay in
the overlay; a desktop-context click opens the client window even while a game
runs unfocused).

**No external `steam://` URL reaches the overlay browser.** The documented
`steam://overlay` command is gone from current binaries; an externally invoked
`steam://openexternalforpid` never reaches its JS handler (the client raises
its main window over the game instead); even a bare `steam://openurl/`
navigates the desktop client and raises it over the game. The overlay is
driven from inside the shared JS context, through the surface instance's
navigator (above).

- **Group-chat durability limit**: `ShowChatRoomGroupDialog` needs the toast
  popup's own `params.browserInfo`, read from a provider *above* the
  notification fiber (instance objects are NOT valid browserInfo): the dialog
  is keyed on its `m_unPID`, and a wrong object opens on the wrong surface. No
  restart-independent way to obtain it is verified, so group chat keeps exact
  same-session, same-surface replay only.
- **Live game focus**:
  `SteamClient.System.UI.RegisterForOverlayGameWindowFocusChanged` is the
  client's own focus signal, passing the focused overlay's appid and PID
  (`OnOverlayGameWindowFocusChanged(e,t)`); the appid whose overlay exists comes from
  `SteamClient.Overlay.GetOverlayBrowserInfo()`.

## Catalog: client-sourced types (`eSource=1`)

Components are what `dNi` returns for each type in the 2026-12-13 bundle.

| # | type | Steam's click (component) | durable call |
|---|---|---|---|
| 1 | DownloadCompleted | `Dk().App(appid)` (`Jji`; observed) | `App(appid)` |
| 2 | FriendInvite | client no-op (overlap list `Foa`) | — (arrives as server FriendInvite) |
| 3 | FriendInGame | `ShowFriendChatDialog` via `d4` (`$ji`) | `ShowFriendChatDialog(steamid)` |
| 4 | FriendOnline | `ShowFriendChatDialog` via `d4` (`eMi`; observed) | `ShowFriendChatDialog(steamid)` |
| 5 | Achievement | `Rk("SteamIDAchievementsPage", appid)` (`nMi`) | `SteamWeb`: resolved template |
| 6 | LowBattery | dismiss only (`sMi`) | none |
| 7 | SystemUpdate | `D9().Settings("System")` (`mMi`) | `Settings("System")` |
| 8 | FriendMessage | `ShowFriendChatDialog` via `d4` (`vMi`; observed). In Big Picture a non-empty `response_steamurl` opens an accept menu instead | `ShowFriendChatDialog(steamid)` |
| 9 | GroupChatMessage | `ShowChatRoomGroupDialog(i.params.browserInfo, chat_group_id, chat_id)` (`yMi`) | none: needs the toast's session-only browserInfo; exact replay only |
| 10 | FriendInviteRollup | `ShowInvitesDialog(instance)` (`bMi`), a gamepad route | `SteamWeb`: pending invites page, where server FriendInvite (`WMi`) sends the desktop click |
| 12 | FamilySharingStopPlaying | none (`xMi`) | none |
| 14 | Screenshot | `Dk().Media.Screenshot({state:{id: screenshot_handle}})` (`qji`) | `Media.Screenshot(id)`; `Media.Grid` without a handle |
| 15 | CloudSyncFailure | `Dk().App(appid)` (`Yji`) | `App(appid)` |
| 16 | CloudSyncConflict | `Dk().App(appid)` (`Xji`) | `App(appid)` |
| 17 | IncomingVoiceChat | `ShowFriendChatDialog` via `d4` (`tMi`; observed: opens chat, does not accept); Big Picture opens the voice Quick Access tab | `ShowFriendChatDialog(steamid)` |
| 18 | ClaimSteamDeckRewards | `D9().Account()` (`SMi`), a gamepad-only method; renders only with a Deck controller | none |
| 21 | HardwareSurvey | survey modal (`CMi`) | none |
| 22 | LowDiskSpace | `BEr(0)` confirmation dialog whose OK opens Settings → Storage (`pMi`) | none (dialog-mediated) |
| 23 | BatteryTemperature | dismiss only (`DMi`) | none |
| 24 | DockUnsupportedFirmware | firmware modal `_oa()` (`wMi`) | none |
| 25 | PeerContentUpload | dispatcher returns null | none |
| 26 | CannotReadControllerGuideButton | info modal (`TMi`) | none |
| 33–36, 38 | OverlaySplashScreen … TimerExpired | explicit no-op (`OMi`, `kMi`, `jMi`, `MMi`, `NMi`) | none |
| 40 | SteamInputActionSetChanged | none (`JMi`) | none |
| 41–43 | RemoteClient*/StreamingClient | none (`YMi`, `XMi`, `ZMi`) | none |
| 45 | PlaytimeWarning | `Dk().RequestPlaytimeDialog("manual")` (`UMi`) | `RequestPlaytimeDialog("manual")` |
| 50, 55, 57 | GameRecording error/start/marker | explicit no-op (`QMi`, `nNi`, `$Mi`) | none |
| 53 | RequestedGameAdded | `Dk().App(appid)` after a package→app lookup (`BMi`) | none: the lookup is not reachable |
| 54 | ClipDownloaded | `Dk().Media.Clip({state:{id: body.clip_id}})` (`eNi`) | see server 24 |
| 56, 58 | GameRecordingStop/InstantClip | `Dk().Media.Clip({state:{id: clip_id}})` (`rNi`, `iNi`) | `Media.Clip(id)`; `Media.Grid` without an id |
| 61 | HardwareUpdateAvailable | `Dk().Settings(useInGamepadUI() ? "System" : "Controller")` (`gMi`) | `Settings("Controller")`; `"System"` on a gamepad navigator |
| 62 | ControllerLowBattery | dismiss only (`cMi`) | none |
| 63, 64 | ControllerConnected/Disconnected | none (`lMi`, `uMi`) | none |
| 65–67 | not in the vendored proto | logged-in-user toast (`dMi`), `SteamWeb("steam://open/apprunningcontrols")` (`fMi`), gamepad Account route (`aNi`) | `ExecuteSteamURL("steam://open/main")` (absent from the catalog) |
| 19, 20 | GiftReceived, ItemAnnouncement | client no-op (overlap list `Foa`) | — (handled as server types) |

## Catalog: server-sourced types (`eSource=2`)

Steam's mapping here is data-driven: the link registry `cki` (HelpRequest,
MajorSale, General, ModeratorMsg, PlaytestInvite, ReportedContent), the family
registry `dki` and the component map `lNi`, each producing an https URL from
`item.body_data` (JSON) and opening it with `Bk` → `SteamWeb`. Clicking also
marks the item read (`p4` → `MarkItemRead`), which this plugin does not
replicate. Link-registry clicks add Steam's `snr` navigation parameter
(`AddNavParamToURL`), which is tracking and is not reproduced.

Type numbers follow the published `ESteamNotificationType`
(SteamTracking, `steammessages_notifications.steamclient.proto`); note
`SendToPhone = 23` sits between ClipDownloaded's neighbours, so
ClipDownloaded is 24.

| server type | Steam's call (source) | body fields used |
|---|---|---|
| 2 Gift | `SteamWeb(ResolveURL("PendingGift"))` (`GMi`) | — |
| 3 Comment | `SteamWeb(community + rollup url)` (`KMi`) | rollup `url` |
| 4 Item | `SteamWeb(community + profiles/<me64>/inventory)` (`PMi`) | — |
| 5 FriendInvite | desktop: `SteamWeb(community + profiles/<me64>/friends/pending)`; Big Picture: `ShowInvitesDialog` (`WMi`) | — |
| 6 MajorSale | `SteamWeb(body.link)` (`cki`; Steam China rewrites the store host, not mirrored) | `link` |
| 8 Wishlist | >1 apps: store + `wishlist/profiles/<me64>/?wng=<appids>#sort=discount`; else the app's store page when app data is loaded, falling back to store + `wishlist/profiles/<me64>/?appid=<appid>#sort=discount` (`FMi`); the fallback is the branch reproduced | `count`, `appid`, `appids` |
| 9 TradeOffer | `SteamWeb(community + profiles/<me64>/tradeoffers)` (`IMi`) | — |
| 10 General | `SteamWeb(body.link)` (`cki`) | `link` |
| 11 HelpRequest | `SteamWeb(help + wizard/HelpRequest/<ticket>)` (`cki`) | `ticket` |
| 12 AsyncGame | `SteamWeb(community + my/gamenotifications/)` (`RMi`) | — |
| 14 ModeratorMsg | `SteamWeb(community + my/moderatormessages/<msgid>)` (`cki`) | `msgid` |
| 15, 18–21 family/parental | `SteamWeb(store + account/familymanagement?tab=requests)` (`dki`) | — |
| 16 FamilyInvite | `SteamWeb(store + account/familymanagement/join?invitation=<familyid>)` (`dki`) | `familyid` |
| 17 FamilyPurchaseRequest | `SteamWeb(store + cart/purchaserequest/<familyid>/<request_id>)` (`dki` → `xqn`) | `familyid`, `request_id` |
| 22 RequestedGameAdded | `App()` after a package→app lookup (`BMi`) | not routed |
| 24 ClipDownloaded | `Media.Clip({state:{id: body.clip_id}})` (`eNi`) | `clip_id` |
| 28 PlaytestInvite | `SteamWeb(store + account/gatedaccess?appid=<appid>)` (`cki`) | `appid` |
| 29 TradeReversal | `SteamWeb(community + my/tradehistory)` (`LMi`) | — |
| 30 ReportedContent | `SteamWeb(community + my/reportedcontent/<id>)` (`cki` → `ski`) | not routed: absent from the catalog, gets `ExecuteSteamURL("steam://open/main")` |

`<me64>` is the current user's steamid64; `frontend/identity.ts`
reads it from Steam's `App.GetCurrentUser().strSteamID` at each capture. Base URLs come from
`SteamClient.URL.GetSteamURLList` at plugin startup — the same source Steam's
own `TS.COMMUNITY_BASE_URL` / `STORE_BASE_URL` / `HELP_BASE_URL` are filled
from.

## Test harness

`window.NotificationStore` is a global in Steam's shared JS context (module
60917 ends with `window.NotificationStore = ne`). Its store carries per-type
test methods that synthesize a real protobuf and run the full toast pipeline:
`TestDownloadComplete(appid)`, `TestFriendOnline()`, `TestFriendIngame(name)`,
`TestFriendMessage(steamid|null, text)`, `TestIncomingVoiceChat()`,
`TestAchievement(appid)`, `TestSystemUpdate(type)`, `TestFriendInviteRollup(n)`,
`TestCloudSyncConflict(appid)`, `TestCloudSyncFailure(appid)`, and more
(search `strTest:` in the registry). This removes the "needs another person"
constraint for client-type capture testing. Server-type test methods exist
(`TestWishlist`, `TestComment`, …) but funnel into `Dev_AddTestNotification`,
which is an empty function in the shipped build — server types still need a
real event.

`tools/fire` writes a command file the plugin's debug poll picks up, so a test
toast can be fired from the shell while Steam runs.

A fired test can still be swallowed by the type's own gating, silently: the
test methods call `OnNotification`, which applies the same suppression real
notifications get. Known cases, all verified by firing:

- SystemUpdate (`BSkipSystemUpdateNotification`, state held in memory until
  restart): the same update type repeats at most once a week, and type 1
  ("update available") after a type 2 ("restart required") is suppressed
  unconditionally, since a restart notice supersedes an availability notice.
- Server types are gated per user preference: `BToastEnabled` checks the
  stored `notificationPreferences` row for the server type (cached in
  `userdata/<accountid>/config/localconfig.vdf` under
  `CachedNotificationPreferences`; bit 8 of `notification_targets` is the
  toast), falling back to the item's own `notification_targets` when no row
  exists. On this machine Wishlist, Comment, Item, HelpRequest and
  PlaytestInvite have the toast bit off, so those types never toast here —
  synthetic or real — until enabled in Steam Settings → Notifications.

When a fire produces a `dev-fire:` log line but no `from-toast` line, suspect
this class of gate, not the pipeline.

Server types go through the real ingestion path instead of the stubbed test
methods: `tools/fire --server <type> '<body-json>'` (and `--wishlist [appid]`)
hands a synthetic rollup to `OnServerNotification` — found by webpack export
search, since the server store is not a window global — which is the exact
entry live server events take. Verified live with a Gift: the toast rendered
by Steam's own component, `eSource=2` extraction read
`data.type`/`data.item.body_data` as coded, and the route resolved to
`steam://openurl/` + the `PendingGift` template (today the `SteamWeb` call
with the same URL). The loader
(`LoadServerToastRequiredData`) blocks some types on data being present:
Wishlist/AsyncGame need a known appid, Gift/TradeOffer need the
account's persona loaded (a friend works), FriendInvite needs the requestor's.

## Answers to the questions this analysis started from

1. **A field or resolver?** No single one. `fnNotificationResolved` is toast
   dismissal. The general mapping is the master dispatch (`dNi`) plus the
   server registries (`cki`, `dki`, `lNi`); the server half is genuinely data-driven
   (`link(body_data)` → URL), the client half is per-type code over a small
   navigation vocabulary.
2. **Can `steam://` be invoked from inside the notification?** Effectively
   yes: every web-bound click Steam performs already goes through
   `steam://openurl/` (that is what `SteamWeb` emits), and `steam://url/<Name>`
   resolves through the same `SteamClient.URL` table the components use. This
   plugin resolves templates at capture time, but delivers the navigator call
   itself, because only the surface navigator reaches the overlay.
3. **Do the types group?** Yes, but the real split is client-handled vs
   server-webbed, then by activate primitive: chat-dialog types, library-nav
   types, URL types, settings types, modal types, and inert types. The
   person/game/store/account intuition maps onto those, but Steam's own axis is
   the vocabulary above.
