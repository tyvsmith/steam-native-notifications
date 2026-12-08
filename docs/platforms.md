# Platform support

Where the plugin stands on each platform Steam runs on. Dated validation
history lives in the linked PRs and issues; the full earlier analysis is
[docs/platforms.md at 4cc62fb](https://github.com/tyvsmith/steam-native-notifications/blob/4cc62fb2a79a3f4d2a7e552742bfad37eea636fa/docs/platforms.md).

## Matrix

| platform | status | delivery | click |
|---|---|---|---|
| Linux, native Steam (64-bit client) | **shipped** | `notify-send` to the FreeDesktop daemon, through the host relay | live `default` action launches the canonical Steam URL; Quickshell keeps a fixed argv for history |
| Windows | **shipped**, EXPERIMENTAL | WinRT toast via `notify-action.ps1` (Windows PowerShell 5.1) | canonical Steam URL stored in the toast, then one-shot route-aware focus |
| Linux, Flatpak Steam | unsupported by Millennium; plan in [#84](https://github.com/tyvsmith/steam-native-notifications/issues/84) | — | — |
| macOS | unsupported; plan in [#83](https://github.com/tyvsmith/steam-native-notifications/issues/83) | — | — |

Requirements: Steam's 64-bit client (`steamrt64` / `steamrt3c`, Stable since
2026-11-11) on Linux, and Millennium 3.6.3 or newer.

**Unsupported** means the backend loads, logs `unsupported platform: <os>`
once, materializes no helper, and `Notify` answers `"unsupported"`, so Steam
keeps its own toast.

**Shipped** means the frontend closes Steam's toast only after `Notify`
answers `"ok"`. That acknowledges the helper launch, not a displayed banner:
a later helper failure can leave no OS notification. Disabling both Steam and
OS notifications for a context closes Steam's toast without delivery.

## What differs per platform

The backend reads LuaJIT's `jit.os` once at load
([jit.* library](https://luajit.org/ext_jit.html)); the frontend reads
`navigator.platform` (frontend/platform.ts) for the Windows-only presentation
controls. `Notify` carries `title body image url suppressPopup`; the POSIX
helper takes the first four.

| piece | Linux | Windows |
|---|---|---|
| runtime directory | `$XDG_CACHE_HOME/steam-native-notifications` (`~/.cache/...`) | `%LOCALAPPDATA%\steam-native-notifications` |
| `millennium.steam_path()` | `~/.steam/steam/` | `HKCU\Software\Valve\Steam\SteamPath` |
| helper spawn | `sh <helper> ... >/dev/null 2>&1 &` | ffi `CreateProcessW` with `CREATE_NO_WINDOW`, payload in `<id>.notify` |
| helper | `tools/notify-action` (POSIX sh) | `tools/notify-action.ps1` (WinRT), no vendored binary |
| app identity | `steam` desktop entry | per-user AUMID, icon extracted from `steam.exe` |
| host focus | `backend/focus/wayland.lua`, nested Gamescope only | `tools/game-focus.ps1` |
| dev tools | `tools/fire`, `tools/capture`, `tools/config`, `tools/mep` | same files under `bun`; `tools/capture` also reads the notification database |

The runtime directory holds `plugin.log`, the materialized helper,
`steam-dir` (Millennium's `steam_path()` answer, rewritten at each load),
`.control-requests/<id>/result` replies and `icons/`; on Windows also
`<id>.notify` payloads, `steam.ico` and `.wpn-backoff`. `tools/test-backend`
loads the backend under Linux, Windows (with and without ffi) and an
unsupported OS.

## Linux, native Steam

`docs/architecture.md` describes this platform.

- Millennium hosts the backend inside Steam's pressure-vessel container,
  which has no `notify-send`, `gdbus` or `curl`; `tools/notify-action` reruns
  itself on the host through `steam-runtime-launch-client --alongside-steam --host`
  ([#66](https://github.com/tyvsmith/steam-native-notifications/pull/66))
- `~/.steam/steam` leads the helper's Steam-directory guesses, behind the
  published `steam-dir`: it is a symlink to the install on Valve's layout and
  on Debian's `~/.steam/debian-installation`
- when `GetServerInformation` names Quickshell, the helper adds
  `omarchy-exec-argv:["steam","<canonical-url>"]` so Quattro history can
  replay the click; other daemons get only the standard action, so their
  history and reboot durability are best effort
- observed: delivery with artwork, live-banner exact replay, history clicks
  with Steam running and fully stopped, and fallback after restart
  ([#27](https://github.com/tyvsmith/steam-native-notifications/issues/27),
  [#10](https://github.com/tyvsmith/steam-native-notifications/pull/10))
- open: shell/login and host-reboot survival, other notification daemons,
  clean shutdown ([#59](https://github.com/tyvsmith/steam-native-notifications/issues/59)),
  X11 host focus ([#15](https://github.com/tyvsmith/steam-native-notifications/issues/15))

## Windows

    delivery: backend writes <id>.notify, CreateProcessW powershell.exe
      -File notify-action.ps1 -Id <id>: read payload, re-encode artwork,
      show ToastGeneric with activationType="protocol", exit
    click: Windows launches steam://steam-native-notifications/notification/<envelope>;
      Steam hands it to frontend/steamurl.ts; clickbridge.ts replays on a
      matching live surface, else dispatches the durable fallback; then
      notify-action.ps1 -FocusKind main|chat pulses the selected window and exits

- `notify-action.ps1 -Setup` runs at every load and idempotently registers
  the per-user AUMID under `HKCU\Software\Classes\AppUserModelId`;
  `-Teardown` removes it
- Windows PowerShell 5.1 is required for WinRT projection (`pwsh` cannot);
  without LuaJIT ffi the backend leaves Steam's toast
- Steam's own `steam:` scheme carries the click because a private `snn:`
  scheme never launched from a toast; Steam forwards the registered section
  to the frontend
- the focus pulse guarantees visibility above ordinary windows, not keyboard
  focus; Windows refused every direct foreground API in the VM
- `GameHostFocus` runs `tools/game-focus.ps1` with a two-second cutoff;
  conflicting or changed ownership answers `unknown`
- validated by protocol invocation in one Windows 11 VM: canonical URL
  storage, exact replay, fallback after a power cycle and a full Steam stop,
  focus selection; earlier helper evidence is in the
  [hardware report](https://github.com/tyvsmith/steam-native-notifications/issues/30#issuecomment-6400560565)

Remaining work:

- presentation settings and Notification Center-only delivery on native hardware
- host focus during real GPU gameplay and alt-tab history clicks
  ([#14](https://github.com/tyvsmith/steam-native-notifications/issues/14))
- human banner and history clicks, physical fullscreen, clean planned reboot
- `scenario="urgent"` opt-in for Focus Assist bypass; `-Teardown` validation
