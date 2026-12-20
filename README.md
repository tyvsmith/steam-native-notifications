# Steam Native Notifications

Send Steam notifications to your operating system, with artwork and click actions.
Choose where notifications go while playing and on the desktop. System notifications
follow your OS settings, including Do Not Disturb and notification history where supported.

![Achievement toast on the desktop](docs/images/toast-achievement.png)
![Download complete toast on the desktop](docs/images/toast-download.png)

It is a [Millennium](https://steambrew.app) plugin: [install the `.star`](docs/install.md#millennium-plugin).
Coming from the retired standalone preview? Follow
[Migrating from standalone](docs/install.md#migrating-from-standalone) first.

Linux needs Steam's 64-bit client (RT3, Stable since 2026-11-11) and
Millennium 3.6.3 or newer. RT3 means Steam's client runtime, not a game's
compatibility tool.

- **Linux:** Wayland is supported. X11 support is currently missing, including
  [native game-focus detection](https://github.com/tyvsmith/steam-native-notifications/issues/15).
- **Windows x64:** Experimental, with less test coverage than Linux. See
  [platform coverage](docs/platforms.md).
- **macOS and Flatpak Steam:** Unsupported. See [platform coverage](docs/platforms.md).

The [rolling pre-release](https://github.com/tyvsmith/steam-native-notifications/releases/tag/latest)
provides the newest `.star` from `main`. For a numbered build, see the
[latest stable release](https://github.com/tyvsmith/steam-native-notifications/releases/latest).

## Configure notifications

Open **Steam menu → Millennium → Plugins → ▾ → Configure**.

![Plugin settings page in Millennium](docs/images/settings.png)

| Context | Default | Available choices |
| --- | --- | --- |
| In game | Steam + System | Steam only, System only, Steam + System, Off |
| On desktop | System only | Steam only, System only, Steam + System, Off |

Turn off **Enable Steam Native Notifications** to restore Steam's normal behavior
without losing your preferences. Use **Send test notification** to check delivery.

The context follows Steam's toast surface; Steam can still use its game overlay
after you alt-tab. Notifications must be enabled in Steam for the integration to
capture them. Linux notification history and retained click actions depend on your
notification daemon; retained actions are verified with Quickshell/Quattro.

## Install, update or remove

See the [installation guide](docs/install.md).

## Get help or contribute

Run `bun run test:shared` for offline frontend and developer-tool checks on Linux
or Windows. `bun run test:linux` runs Lua/Wayland checks; `bun run test:windows`
runs native PowerShell checks. `bun run test` runs shared and current-platform
checks. Run `bun run typecheck` separately for TypeScript validation.

- [Troubleshoot delivery](docs/install.md#troubleshoot)
- [Platform support and limitations](docs/platforms.md)
- [Architecture](docs/architecture.md) and [notification types](docs/notification-types.md)
- [Release roadmap](https://github.com/tyvsmith/steam-native-notifications/issues/30)
- [Report a problem](https://github.com/tyvsmith/steam-native-notifications/issues/new)
