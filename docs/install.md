# Install Steam Native Notifications

Steam Native Notifications is a Millennium plugin with a settings panel under
**Steam menu → Millennium → Plugins**.

## Millennium plugin

Requires [Millennium](https://steambrew.app) 3.5 or newer; Linux requires 3.6.3
or newer on Steam's 64-bit client. Native Linux is the primary platform; Windows
support is experimental.
Linux requires `notify-send`, `curl`, `steam` and POSIX shell utilities. Windows
uses the built-in Windows PowerShell 5.1, not PowerShell 7.

### Install

1. Download `me.tysmith.steam-native-notifications.star` from the
   [latest stable release](https://github.com/tyvsmith/steam-native-notifications/releases/latest)
   or the [rolling pre-release](https://github.com/tyvsmith/steam-native-notifications/releases/tag/latest)
2. Copy it, keeping that filename, into Millennium's plugins directory:

   | Platform | Directory |
   | --- | --- |
   | Linux | `${XDG_DATA_HOME:-~/.local/share}/millennium/plugins/` |
   | Windows | `<Steam>\millennium\plugins\` (usually under `C:\Program Files (x86)\Steam`) |

   Create the directory if needed
3. Fully exit and reopen Steam, then enable **Steam Native Notifications** under
   Millennium → Plugins. Restart Steam again if enabling it does not load the panel
4. Open **Steam menu → Millennium → Plugins → ▾ → Configure**,
   then select **Send test notification**

### Update or remove

To update, replace the `.star` and fully restart Steam. Disabling and re-enabling
the plugin is not a substitute for a full restart with this packed format.
The newest stable build always lives at one URL, so a scripted update is one
download into the plugins directory:

```sh
curl -L -o "${XDG_DATA_HOME:-$HOME/.local/share}/millennium/plugins/me.tysmith.steam-native-notifications.star" \
  https://github.com/tyvsmith/steam-native-notifications/releases/latest/download/me.tysmith.steam-native-notifications.star
```

Millennium only checks for plugin updates through the steambrew.app store, so a
manually installed build gets no in-client update notice.

To remove, exit Steam and delete the `.star`. On Windows, first remove the
per-user notification registration from Windows PowerShell 5.1:

```powershell
& "$env:LOCALAPPDATA\steam-native-notifications\notify-action.ps1" -Teardown
```

Then reopen Steam. Settings and cached files are retained.

### Build from source

From a checkout with Bun installed:

```sh
bun install --frozen-lockfile
bun run build
```

**Building installs the plugin** into Millennium's plugins directory. Fully
restart Steam afterward. To pack without changing the live installation, run
`./node_modules/.bin/starlight pack -o dist`.

## Migrating from standalone

The standalone Bun host is retired. Remove it before enabling the plugin;
running both delivers every notification twice.

1. Stop and unregister the standalone service:

   ```sh
   snn teardown
   ```

   On Windows without the `snn` command, run this in Windows PowerShell instead:

   ```powershell
   Get-ScheduledTask -TaskName 'Steam Native Notifications-*' | ForEach-Object {
     Stop-ScheduledTask -InputObject $_; Unregister-ScheduledTask -InputObject $_ -Confirm:$false }
   ```

2. Remove the package:

   ```sh
   bun remove --global @tyvsmith/steam-native-notifications
   ```

3. Only after the service has stopped, delete `.cef-enable-remote-debugging`
   from the Steam root (`~/.steam/steam` on Linux, usually
   `C:\Program Files (x86)\Steam` on Windows). Standalone created this marker,
   and it exposes Steam's unauthenticated DevTools endpoint on 127.0.0.1:8080:
   any local process can control the logged-in client. A running standalone
   daemon recreates the file when it is deleted
4. Delete the standalone settings and state:

   ```sh
   rm -f ~/.config/steam-native-notifications/standalone.json*
   rm -rf ~/.local/state/steam-native-notifications/standalone*
   ```

   On Windows these are `standalone.json*` and `standalone*` under
   `%LOCALAPPDATA%\steam-native-notifications\`
5. Fully exit and reopen Steam
6. [Install](#install) and enable the Millennium plugin. Preferences do not
   carry over; set them again in the plugin panel

## Troubleshoot

- **No system notification:** check the master switch, selected delivery option,
  Steam's own notification settings and your OS notification history/Do Not Disturb
- **Millennium panel missing or stale:** confirm the plugin is enabled and fully
  restart Steam. From a checkout with Bun installed, run `bun tools/capture`
- **Clicks differ after Steam restarts:** only supported destinations have a
  durable fallback; see [notification types](notification-types.md)
- **Every notification arrives twice:** the retired standalone host is still
  running; follow [Migrating from standalone](#migrating-from-standalone)

For a bug report, include your OS, Steam client/runtime, integration version and
whether the test button delivered a notification. Logs are at
`~/.cache/steam-native-notifications/plugin.log` on Linux and
`%LOCALAPPDATA%\steam-native-notifications\plugin.log` on Windows. XDG overrides apply
on Linux. Inspect logs before sharing; earlier verbose sessions may contain
notification text or account identifiers.
