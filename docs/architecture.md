# Architecture

A Millennium plugin that mirrors Steam's in-client notification toasts to the
desktop notification daemon, keeping the artwork and the click. Each click
carries both Steam's exact captured handler token and a catalog-derived durable
call: the navigator call Steam's own handler makes. The bridge replays Steam's
handler only while the click surface still matches; otherwise, or after a Steam
restart, it runs that call on the live surface's navigator.

This file is the working context that is not obvious from the code. The rest
of the doc map: `docs/steam-routing.md` is the analysis of Steam's shipped UI
bundle (how its clicks actually work); `docs/notification-types.md` maps
every type number to a name and what Steam's click does;
`docs/decisions/click-replay.md` is the measured record behind the hybrid
design, including its incidents and memory result; `docs/regeneration.md`
records how the routing catalog and protobuf schema were restored from
`backup/routing-catalog`;
`docs/platforms.md` is the platform support matrix (the paths and calls
that differ per OS, and the delivery plan where nothing delivers yet).

## The pipeline

```
Steam renders a toast (its own CEF popup window)
  frontend/runtime.ts     hook g_PopupManager, wait for paint, read the DOM
  frontend/notification.ts decode Steam's attached notification
  frontend/routes.ts      derive the durable navigator call from the decoded fields
  frontend/replay.ts      walk the toast's fiber tree, stash its click handler
  frontend/choose.ts      which handler a click may run (pure, offline-tested)
  frontend/click.ts       make the versioned token/surface/call envelope
  backend/main.lua        marshal the payload to the helper
  tools/notify-action     Linux: live action launches the canonical Steam URL;
                          Quickshell also gets a fixed argv history hint
  tools/notify-action.ps1 Windows: store the same URL in the WinRT toast
  frontend/steamurl.ts    validate the URL and enter the shared dispatcher
  frontend/clickbridge.ts select replay or fallback for the live surface
       same surface       invoke the exact handler by random token
       changed/restarted  run the durable call on the live surface's navigator
  backend/main.lua        Windows only: request one route-aware focus pulse
```

`frontend/fiber.ts` owns the `__reactFiber` discovery both walkers share;
`frontend/toast.ts` parses a toast's window name once and finds its portal
root once, for decode, dismissal and replay; `frontend/steam.ts` owns the
`g_PopupManager` lookups;
`frontend/log.ts` owns `dlog`/`safeJson`; `frontend/logvocab.ts` holds the
prefixes that are `tools/capture`'s grep contract; `frontend/settings-schema.ts` defines the settings and the panel policy,
`frontend/settings.ts` keeps the live snapshot, and `SettingsPanel.tsx` (built
from Millennium's own components) holds independent
Steam/OS controls for desktop and game contexts, Windows Notification Center-only
controls, and the test door behind `devMode`; `frontend/presentation.ts` resolves
a captured toast's policy and `frontend/platform.ts` caches the backend platform;
`frontend/devfire.ts` is the `tools/fire`
door, gated on the `devFire` developer toggle.

## Capture

Steam draws every toast as its own CEF popup named
`notificationtoasts_<N>_desktop` (no game focused) or
`notificationtoasts_uid<appid>-<N>_uid<pid>` (rendered in a game's overlay
context; Steam's popup constructor appends the target overlay's `m_unPID`).
The identity portion is opaque: Steam uses a counter and Millennium synthetic
toasts currently use `undefined`. Only the `_desktop` marker or a bounded,
positive overlay appid determines the captured surface; the trailing PID
names the game process whose overlay the toast rendered in.
The window title is all the compositor sees; the text exists only in the
popup's DOM, which is why the reader runs inside Steam's own JS context.
`g_PopupManager` is not public API — it is what the shipping
kitsune-notifications plugin uses, which is the only reason to trust it.

The popup exists before it paints, so delivery polls for text (~1.2s) rather
than trusting a settle delay. Each popup name delivers at most once. Delivery
uses one settings snapshot per captured surface; a toast painted before the
first settings load stashes its handler, then waits for that load. The default-on
`integrationEnabled` master disables OS delivery and preserves Steam when off,
without modifying the saved context preferences. The panel disables
dependent controls and its test button while the master is off. Developer
opt-in remains independent. Changes affect subsequent captures.

With integration enabled, OS and Steam visibility are
independent: both enabled sends a copy and preserves Steam; both disabled
dismisses Steam without sending a copy. Replacing Steam with an OS notification
invokes the toast's bound `onDismiss` only after the backend acknowledges launching
delivery. Discovery requires the matching popup portal, notification identity and
one callback. Missing or ambiguous callbacks preserve Steam; callback failures
are logged without a raw-close fallback. Direct
CEF window closure bypasses native cleanup and can stall Steam's animation queue.
A failed request preserves Steam, but a successful launch does not establish
whether the OS displayed a banner. Unknown capture surfaces preserve Steam
and skip mirroring. Closing happens after capture, so a brief flash is possible.

Defaults enable OS notifications in both contexts and preserve Steam only
in games. Windows Notification Center-only preferences default off, appear
only when OS delivery is enabled, and set `SuppressPopup` before WinRT `Show`.
Linux ignores those preferences. Steam's capture surface can lag after
alt-tab, so an explicitly silent game-context copy can remain silent there.

## Push and recovery

Nothing polls settings, commands, clicks or health while idle.

- The Steam panel subscribes to pushed settings
- Explicit status requests probe responsiveness; a running backend alone
  does not prove an idle renderer is responsive
- Millennium receives control requests through its backend config-change
  callback, then invokes the plugin's exported frontend handler
- Request-scoped file watchers receive correlated Millennium replies; expired
  requests and unloaded frontends cannot acknowledge execution

Millennium's config-change callback and frontend export invocation bypass the
main-world config subscription that missed updates in the isolated plugin.
The CLI transport owns its temporary config entry and reply directory. Stored
requests are never replayed at startup.

Timers remain for request deadlines, disconnected/startup retries, waiting for
a dialog to close, toast painting and click-triggered window creation. These
flows stop when completed or disposed; there is no recurring healthy-idle tick.
A dead transport cannot push its own failure into the panel. The next action or
status request detects that failure.

## The click path

At capture, `replay.ts` walks the toast's tree: find the first fiber
(`fiber.ts`), climb to the toast's HostPortal root (toasts are
portal-rendered from the main window's tree — rooting higher once swept 673
candidates), BFS downward collecting every function-valued
`onClick`/`onActivate`, and let `choose.ts` pick:

- **twin** — the deepest `onClick` that IS (`===`) an `onActivate` seen
  shallower. Steam drills the same handler object down the toast's wrapper
  chain, and only the DOM end pairs the activate with the toast-dismissal
  bookkeeping; invoking anything less leaked toast display slots until no
  toast rendered at all.
- **sole** — every candidate is one function object; nothing to mis-choose.
- **refuse** — ambiguous candidates are never invoked. A wrong invoke ACTS
  (a voice-chat accept answers the call). A separately verified catalog route
  can still handle the click; without one, the notification remains inert.

A clickable notification crosses the positional RPC's url argument as
`steam://steam-native-notifications/notification/<base64url-envelope>`, built
by `frontend/click.ts`; both helpers check that one shape and pass it to the OS
unchanged. The version-2
envelope contains a cryptographically random 128-bit replay token, capture
surface appid (`0` for desktop), durable call or `null`, and the desktop
window family (`main` or `chat`) used for replay preparation and platform focus.
It contains no notification text or artwork. The call is `{call, args}`: a
Steam method name and its arguments, both allowlisted by `frontend/click.ts`
(`App`, `SteamWeb`, `Settings`, `Media.*`, `RequestPlaytimeDialog`,
`ShowFriendChatDialog`, `ExecuteSteamURL`). Version-1 envelopes in daemon
history carry the older steam:// route or action token and decode into the
same calls (`docs/steam-routing.md`, "Version-1 fallbacks").
Known Steam types use only observed catalog calls; known inert types remain
inert. A type absent from the catalog gets the neutral
`ExecuteSteamURL("steam://open/main")` while its exact callback remains
preferred.

Millennium marks its synthetic notification object with `millennium: true`.
An explicit, valid `data.activationUrl` is used when a future emitter supplies
one. Valid routes are bounded, whitespace/control-free lowercase `steam://`
URLs that fit the canonical click envelope. For current Millennium versions,
its registered route or any update title from its 20 active locales maps to
`steam://millennium/settings/updates`;
other Millennium toasts get only the neutral fallback. The localized display
copy always comes from Steam's painted DOM, never from this routing table. This
also avoids treating Millennium's placeholder type 12 as Steam's unrelated
`FamilySharingStopPlaying` notification.

`frontend/steamurl.ts` registers the `steam-native-notifications` URL section for the
whole Steam session and rejects malformed paths and envelopes. On a matching
live surface the dispatcher tries exact replay first. The stash binds the
capture surface to its closure, so changing the envelope cannot authorize a
different surface. An overlay capture also binds its game process: replay
needs the toast name's PID to equal the focused overlay PID, so a relaunched
game or a second overlay of the same app falls back instead of running a
handler bound to another process. Missing, malformed, or contradictory overlay discovery
refuses dispatch. On a surface mismatch, missing stash entry, replay throw,
or post-restart activation, it runs the durable call on the live surface:
`SteamUIStore.WindowStore.GetOverlayInstance(appid, pid)`, with the focused
overlay PID, yields the game's overlay instance (a missing or foreign one, by
`m_unAppID` or `m_unPID`, refuses the click) and
`MainWindowInstance` the desktop's, and the call runs
on that instance's `Navigator` exactly as Steam's toast handler would. Where
Steam's own in-game toast does nothing (the overlay navigator's `App` is an
empty function), the replayed call does nothing too. Chat runs FriendsUI's
`OpenChatDialog` with the instance's browserInfo and is refused in Big Picture;
`ExecuteSteamURL` always runs on the desktop. A toast with neither a proved
handler nor a call is inert. Group chat has exact replay only: its
room dispatcher requires a toast's session-only browser context, with no
verified replacement after a restart. A desktop navigator call awaits window
creation, then a usable navigator (the rebuilt one after recreation; a timeout
refuses), and Steam's dispatch result before requesting Windows focus; a failed dispatch
or window timeout does not request focus. Clicks arrive through the URL handler;
the legacy click-file input and its polling bridge have been removed.

The replay stash holds the latest 256 chosen closures for the Steam session;
it has no time expiry. The cap is a memory bound, not a click-lifetime policy.
The closures stay in CEF RAM and disappear at restart. The fallback data lives
in the notification URL, so an OS-retained actionable notification can route
without persisting a closure or a plugin route file.

### Host focus correction

- Query `GameHostFocus(appid)` at click time when Steam selects a running game
- Keep the `game` / `desktop` / `unknown` contract, input validation, and platform
  selection in `backend/game_focus.lua`; unsupported platforms load no Linux code
- Isolate Linux Gamescope ownership and surface selection in
  `backend/focus/gamescope.lua`
- Read window state in `backend/focus/wayland.lua` through Millennium's embedded
  LuaJIT and system `libwayland-client.so.0`; no game policy, Python, or helper process
- Check the libwayland ABI once before first use: library, symbols, struct
  sizes, interface names, versions and message counts. A mismatch logs
  `focus: wayland unavailable: <reason>` once and focus stays `unknown` all
  session. A changed dispatcher signature is undetectable
- Bind version 1 of `zwlr_foreign_toplevel_manager_v1` on a separate connection
  with a 500ms event deadline; never activate a window through Wayland
- Override Steam with desktop only when one Gamescope process belongs to the
  selected app ID, one Gamescope window exists, and another window is active
- Return `unknown` on unavailable libraries/protocols, disconnected or stalled
  compositors, or ambiguous ownership; retain Steam's selection
- Keep the Linux correction scoped to nested Gamescope on compatible Wayland
  compositors; X11, GNOME, and KDE providers remain unsupported
- Keep Windows ownership detection in `tools/game-focus.ps1`, called by the
  backend with a two-second deadline
- `GameHostFocus` blocks the Lua backend while it runs: at most 2000ms on
  Windows, 500ms on Wayland
- Corroborate Steam's process records with executable paths, creation times,
  and live ancestry under the selected Steam installation; reject conflicting
  overlay ownership and changes to foreground or process identity during discovery
- Run Windows probes only for clicks or explicit `--host-focus <appid>` developer
  commands; retain Steam's selection when the result is `unknown`

Future providers implement `query(appid)` and are selected by `game_focus.lua`.
Only the Wayland reader exposes window snapshots; native window identities and
protocol details do not cross the frontend RPC. Add another provider when its
platform behavior is verified, not an empty implementation or provider registry.

Desktop chat dispatch targets app ID 0 directly without opening the main Steam
window. Non-chat desktop replay prepares the main window only after checking
that the stashed handler belongs to the selected surface.

On Linux, a live FreeDesktop default action makes the detached helper run
`steam <canonical-url>` with the URL as one argv element. The notification
daemon controls the popup lifetime. When the daemon identifies itself as
Quickshell, the helper also sends `omarchy-exec-argv` containing the fixed
`steam`, URL pair; Quattro can store that vector in its history. Arbitrary
FreeDesktop daemons standardize the action identifier returned to the sender,
not a persistent executable command, so reboot-durable history clicks are
daemon-specific. The new Linux
path has offline coverage and runtime evidence for stored-argv replay and
Achievement fallback after Steam restart/cold start. Quattro history UI clicks
worked with Steam running and fully stopped in the earlier Millennium checks.
Shell/login recovery remains untested. Evidence belongs to its tested build;
see `docs/platforms.md`.

### Log vocabulary

Health and safe policy summaries are always available. `verboseDiagnostics`
defaults false and gates lazy formatting of payloads, routes, callbacks and
exception details. The table includes the detailed forms available after opt-in.
A formatter or logging transport failure never interrupts delivery.

All in `~/.cache/steam-native-notifications/plugin.log` (the Linux runtime
directory; `docs/platforms.md` has the others), truncated at each backend
load and rotated into one `plugin.log.1` backup at 5 MiB (Millennium buffers a packed plugin's logger output away from Steam's
console log, so the backend mirrors every line there itself). The helper
appends there too when it refuses a platform:

| line | meaning |
|---|---|
| `from-toast <name> type=N (Name) source=...` | extraction worked; client payloads include schema-decoded named fields; unknown and Millennium sources are named explicitly |
| `from-toast <name> unknown: no attached notification` | decoding could not identify the toast; exact replay plus `steam://open/main` remain available |
| `toast <name> -> {...}` | delivered; reports replayability, the durable call, and whether a click envelope was attached |
| `toast <name> -> {...} (suppressed: ... notifications off)` | the surface toggle left this toast to Steam |
| `replay: candidates <name> n=K stashed=onClick@D (twin\|sole)` | the walk found and proved a handler |
| `replay: candidates ... n=0 (no fiber key ...)` | the `__reactFiber` convention moved |
| `replay: candidates ... portal=miss` | the HostPortal boundary moved (walked the fallback root) |
| `replay: candidates ... stashed=none (ambiguous)` | no handler is provable; only a verified catalog call can act |
| `replay: candidate <name> #i ...` | per-candidate detail, logged only on anomaly and capped |
| `click-bridge: replay token=<prefix>` | matching-surface exact replay ran |
| `click-bridge: fallback <call>` | the durable call was attempted; later window or navigator failures can refuse it |
| `click-bridge: durable call dropped for <name>: invalid <call>` | capture generated a call the envelope refuses; the click keeps exact replay only |
| `click-bridge: no verified fallback token=<prefix>` | replay was unavailable and no safe call exists |
| `navigator: <type>.<call> appid=N` / `navigator: chat appid=N` | the call ran on that surface's navigator (`desktop`, `desktopoverlay`, `gamepad`, `gamepadoverlay`) |
| `navigator: <call> refused: <reason>` / `unavailable` / `failed` | the call could not run: window instance or method missing, Big Picture chat, or Steam threw |
| `steam-url: registered steam://steam-native-notifications/notification/<payload>` | the canonical activation handler attached |
| `steam-url: click token=<prefix>` | the OS activation URL decoded and entered dispatch |
| `replay: invoke <name> onClick@D age=Ns` then `-> returned without throwing` | the click ran |
| `replay: invoke ... -> no stash entry / THREW ...` | why exact replay did not run |
| `focus: raised kind=<main\|chat> ... target=...` | Windows pulsed the selected Steam window after dispatch |
| `platform: <linux\|windows\|os> runtime: <dir>` | the backend's answer at load (from `jit.os`); `docs/platforms.md` |
| `unsupported platform: <os> -- Steam keeps its own toasts` | logged once at load on any other OS; `Notify` answers `unsupported` |
| `platform: <linux\|windows>` / `identity: <present\|absent> at load\|first toast` | the frontend's platform (from `navigator.platform`) and whether Steam had the signed-in user yet |
| `focus: wayland unavailable: <reason>` | the libwayland ABI check failed once; host focus is `unknown` all session, delivery unaffected |
| `notify-action: unsupported platform ...` / `notify-action: notify-send not found ...` | the helper refused before delivery |
| `helper unavailable: missing: <tools> -- Steam keeps its own toasts` | load-time `notify-action --check` found the host lacking `notify-send`, `gdbus` or `curl`; `Notify` answers `unavailable` all session |
| `focus helper install FAILED ... host focus disabled` | Windows could not write `game-focus.ps1`; delivery still runs, host focus answers `unknown` |

Every reflective failure is fail-closed: the worst case is a notification
that arrives unclickable, never a missing notification and never a wrong
action.

### Known and accepted limits

- Exact handlers are frozen to their capture surface. The bridge checks before
  invoking and uses the durable catalog against current focus when it differs.
  Known notifications without a verified call still fail closed after a
  surface change or Steam restart. Types absent from the catalog open Steam
  generally instead.
- Windows focus is a reversible topmost pulse after a dispatched desktop click.
  The canonical URL VM pass verified history storage, exact replay, and
  Achievement restart/cold-start fallback through active-session protocol
  invocation. The final artifact repeated Achievement exact replay and
  post-restart fallback after the surface and dispatch-completion fixes. UI
  clicks and visual focus were untested in that pass. Human clicks and
  final-candidate physical fullscreen acceptance remain open under Millennium. Chat selection
  accepts the first visible titled `steamwebhelper` window other than `Steam`;
  another Steam dialog can match, so selecting the intended chat is unverified
  when several candidate windows exist. `ShellExperienceHost` can remain the
  keyboard focus owner. See `docs/platforms.md` for measured scope.
- Linux's standard action is live only while the daemon retains it and the
  waiting helper remains its action client. Quattro receives a fixed argv hint
  intended for actionable history. Other FreeDesktop histories may retain a
  row without retaining an executable action, including across a reboot.
- Steam updates can move the fiber conventions (`__reactFiber` keys,
  `memoizedProps`, HostPortal tag 4) or stop drilling the handler object;
  each failure names its layer in the `replay: candidates` line.

## Verified facts

- Steam attaches its decoded notification to the toast's React tree:
  `{ notificationID, rtCreated, eType, eSource, data, ... }`. Client-sourced
  (`eSource=1`), `data` is a Closure protobuf whose values sit positionally
  in `array`; server-sourced (`eSource=2`), a plain rollup
  `{ type, item, url }` whose `item.body_data` is JSON.
- **The React path is strictly better than the notification feed.** An
  incoming voice chat renders as `notificationtoasts_10000_desktop` and
  produces no `RegisterForNotifications` event at all.
- Toast artwork: `steamloopback.host/assets/<appid>/<file>` maps to
  `<steam>/appcache/librarycache/<appid>/<file>`, where `<steam>` is the
  directory the backend publishes from `millennium.steam_path()`
  (`~/.steam/steam` on native Linux, a link to `~/.local/share/Steam`) or
  the helper's per-platform guess (`docs/platforms.md`); friend avatars
  are public CDN URLs, fetched once and cached by notify-action. The fetch
  runs curl with `LD_LIBRARY_PATH`/`LD_PRELOAD` cleared: the helper's host run
  inherits the loader variables of whatever launched Steam.
- A file-backed icon is sent as a `file://` reference in the `image-path`
  hint (`-i` stays the themed fallback) so the daemon can copy it and the
  icon survives into notification history; a path through `-i` becomes
  in-process image-data that history rows lose. Every delivery also names
  `steam.desktop` in a `desktop-entry` hint for app identity (name, logo
  badge, per-app grouping on daemons that read it).
- FreeDesktop body actions must be named `default`. The Linux helper leaves the
  popup lifetime to the daemon and launches the canonical URL only after
  `notify-send` returns that action. Quickshell additionally receives Quattro's
  fixed argv history hint. Expiry does not synthesize an action.
- Frontend-backend RPC rides Millennium's `ffi` bridge with positional
  arguments (`Notify(title, body, image, url, suppressPopup)`), all through
  `frontend/backend.ts`; the retired `callable` transport could not order a
  multi-key object. Millennium 3.5+ returns a Lua string as the plain string,
  and backend.ts decodes each answer once.
- Settings are per-key values in Millennium's config store, read whole through
  `pluginConfig.getAll` and kept current by one `subscribePluginConfig`
  listener; the panel re-reads that snapshot on each change, so a backend,
  `tools/config` or `tools/mep` write shows while it is open. Successful panel writes update the runtime snapshot immediately. CLI writes
  request one explicit reload through the push control channel and report
  whether the live frontend acknowledged it. No idle settings or command poll
  runs. Missing settings use defaults; obsolete development settings have no
  migration path.

## Testing methodology, which is easy to get wrong

- **`tools/capture` first, always.** A stale bundle is indistinguishable from
  a broken feature. A full Steam restart is required for ANY change, backend
  included (`steam -shutdown && sleep 15 && setsid uwsm-app -- gtk-launch
  steam.desktop`; relaunch again if it is not up — a launch while the old
  instance is dying is silently swallowed).
- **A Steam toast is only clickable while a Steam window has focus**, and a
  `steam://`-style navigation changes a page inside an existing window —
  watch the client, or a working click looks like nothing. Both produced
  wrong conclusions in this project's history.
- **`tools/fire`** needs the `devFire` developer toggle (visible with
  `devMode`; see `.claude/skills/live-verify`). No `dev-fire:` log line
  means the toggle is off or the bundle is stale; a `dev-fire:` line with no
  `from-toast` means one of Steam's own gates ate the toast: SystemUpdate
  allows each update type once a week (in-memory until restart), server
  types obey the user's notification preferences, Gift/TradeOffer/
  FriendInvite injections need a sender persona.
- **Never fire TestIncomingVoiceChat.** The fake call has no caller to hang
  up, never resolves, and wedges Steam's toast queue until restart —
  verified by A/B with zero clicks and zero invokes. Real calls resolve when
  the caller hangs up.
- Server-sourced types go through injection (`tools/fire --server <type>
  '<body-json>'`) into Steam's real `OnServerNotification` ingestion.
  Download completion is the only real-event self-service trigger:
  `steam steam://uninstall/1073390 && steam steam://install/1073390`.

## Dead ends: do not redo these

- **Invoking the bare outermost onActivate** — leaked a toast display slot
  per on-screen click; three clicks silenced every toast until restart.
- **Choosing the handler by source-text similarity** — replaced by function
  identity, which is exact and minification-proof.
- **Walking from the absolute fiber root** — sweeps the whole Steam UI
  (toasts are portals).
- **`OnRespondToClientNotification(id, true)`** as a universal replay
  primitive — only 2 of 45 messages carry a notificationid.
- **Reading the click target from the DOM** — no anchors, no href, no inline
  handlers; it is all React state.
- **Keeping the toast popup alive to dispatch a real DOM click later** —
  Steam owns the popup lifecycle and destroys it on its own schedule.
- **Relying only on Millennium config subscriptions**: external writes can land
  in the main IPC context while the plugin runs in an isolated world. Local
  panel writes publish their result; CLI writes explicitly request a reload
  without adding a timer or reading settings on idle ticks.
- **Compositor rules for hiding Steam's toast** — the plugin invokes Steam's
  native dismissal after capture and delivery acknowledgement.
- The routing catalog's own dead ends (external steam:// URLs into the
  overlay, instance objects as browserInfo, the appid-0 playtime ingestion)
  are recorded beside the current rules in `frontend/routes.ts` and
  `docs/steam-routing.md`.

## Layout

```
millennium.toml           plugin manifest; starlight packs everything below
frontend/index.tsx        Millennium entrypoint + settings panel
frontend/runtime.ts       shared popup lifecycle: hook, wait, deliver (Steam's CEF)
frontend/notification.ts  React tree -> typed notification (feeds the log)
frontend/toasttext.ts      preserve rendered localized copy; split title/body
frontend/click.ts         validate/encode the durable click envelope
frontend/replay.ts        stash Steam's handler by random token; invoke it
frontend/routes.ts        verified durable call catalog
frontend/choose.ts        which handler a click may invoke (pure, offline-tested)
frontend/fiber.ts         the __reactFiber discovery both walkers share
frontend/toast.ts         a toast's name parsed once; its portal-rooted fiber tree
frontend/steam.ts         g_PopupManager lookups: findPopup, mainWindow
frontend/log.ts           dlog/safeJson
frontend/logvocab.ts      the log-prefix vocabulary tools/capture greps
frontend/clickbridge.ts   replay on matching surface; durable call on the live surface otherwise
frontend/overlay.ts       click surface from live focus; navigator and chat calls on it
frontend/backend.ts       the typed ffi bridge to backend/main.lua
frontend/devfire.ts       tools/fire door, gated by a setting
frontend/SettingsPanel.tsx settings panel, built from Millennium's components
frontend/settings.ts      the live settings snapshot over the config store
frontend/settings-schema.ts keys, defaults, validation and panel policy
                          (Millennium-free, so tools import it)
frontend/settings-actions.ts the panel's write serialization
frontend/devcommand.ts    dev-door command validation (tools/fire, devfire.ts)
frontend/diagnostics.ts   the verbose-diagnostics gate behind dlog
backend/main.lua          marshaller + per-OS spawn seam (Millennium Lua host)
backend/game_focus.lua    host focus contract: game / desktop / unknown
backend/focus/*.lua       Linux Gamescope ownership; libwayland binding + ABI check
tools/notify-action       POSIX delivery; live action launches canonical URL,
                          Quickshell gets Quattro's fixed argv history hint
tools/notify-action.ps1   Windows delivery: WinRT toast, protocol-activation
                          click + one-shot route-aware focus (EXPERIMENTAL)
tools/lib/snn.ts          the dev tools' shared paths per platform and the log
                          vocabulary; mirrors backend/main.lua and frontend/log.ts
tools/lib/capture.ts      tools/capture's staleness verdict and newest-source rule
tools/lib/devtools.ts     tools/fire's argument grammar
tools/lib/host-client.ts  status, settings, sample and fire through Millennium
                          (tools/fire, tools/capture, tools/config)
tools/lib/toastdb.ts      what Windows recorded: the notification database and
                          the toast-XML reader
tools/lib/mep.ts          Millennium's external protocol: socket, framing, one
                          request -> one reply (tools/mep is the shell door)
tools/lib/msgpack.ts      the msgpack codec MEP speaks, exact integers
tools/lib/json.ts         JSON with exact integers past 2^53
frontend/steamurl.ts      register and validate the canonical Steam URL
```
