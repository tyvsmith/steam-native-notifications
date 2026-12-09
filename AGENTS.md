# AGENTS.md

A Millennium plugin that mirrors Steam's in-client notification toasts to the
desktop notification daemon, preserving the artwork and the click action.
(CLAUDE.md is a symlink to this file.)

Read `docs/architecture.md` before non-trivial work: the pipeline, the click
path, the log vocabulary, testing methodology, dead ends and the file layout.
`docs/platforms.md` is the support matrix (Linux and Windows deliver; any
other OS keeps Steam's toasts). `docs/steam-routing.md` analyses Steam's own
click handling; `docs/notification-types.md` maps type numbers to names;
`docs/regeneration.md` regenerates the schema; `docs/decisions/` records why.

## Commands

```sh
bun run build                 # type-check, pack + install the .star
bun run typecheck             # tsc --noEmit
bun run test                  # bun suites, then backend and focus tests under LuaJIT
tools/capture                 # running .star current? hook attached? last toasts
tools/config set devFire true # let tools/fire drive Steam
tools/fire TestFriendOnline   # real test toast through Steam's pipeline
tools/fire --server 3 '{...}' # server rollup through OnServerNotification
tools/fire --replay inspect   # stashed handler candidates (invoke: run the latest)
tools/fire --host-focus APPID # probe host focus ownership
tools/mep --methods           # Millennium's external protocol (dev only)
```

The dev tools are bun scripts; on Windows prefix them with `bun`. Building
installs: the .star lands in Millennium's plugins directory. Plugin log:
`~/.cache/steam-native-notifications/plugin.log` (Windows:
`%LOCALAPPDATA%\steam-native-notifications\plugin.log`), truncated at each load.

## Hard constraints

**A full Steam restart is required for ANY change.** `plugin.restart` and
disable/enable leave the backend stopped and never reload the frontend.

```sh
steam -shutdown && sleep 15 && setsid uwsm-app -- gtk-launch steam.desktop
```

An idle client can ignore `steam -shutdown`: watch `pgrep -x steam` for ~30s,
then `pkill -TERM -x steam`, wait ~8s, then `pkill -KILL -x steam` and
`pkill -KILL -x steamwebhelper`. Always `-x`, never `-f` (it matches your shell).
A relaunch while the old instance lives is swallowed; launch again if needed.

**Confirm the running .star before diagnosing anything** with `tools/capture`.
A stale build is indistinguishable from a broken feature.

**A green build proves very little.** The bundler emits undefined names
happily. Run `bun run typecheck` and `bun run test`, then confirm in the client.

**The store packs a bare checkout** (`starlight pack --release --source-commit`,
no install or build): frontend and backend import only committed files, and no
build writes a tracked file. `package.json` keeps no final newline.

**Diagnostics must never throw.** A `JSON.stringify` on a BigInt once killed
every notification. Use `safeJson`; keep `dlog` wrapped. Log prefixes live in
`frontend/logvocab.ts`; `tools/snn.test.ts` fails on a prefix nothing writes.

**The ffi bridge is positional.** `frontend/backend.ts` is the only caller,
one direct `ffi(...)` call per Lua method (Starlight injects the plugin
identity only into direct calls).

**Settings live per-key in Millennium's config store**, read whole through
`frontend/settings.ts`; any writer reaches a running frontend without a restart.

## Testing notifications

- **A Steam toast is only clickable while a Steam window has focus.** Results
  taken unfocused are meaningless.
- **Watch the client while clicking:** a `steam://nav/...` route changes a page
  in place.
- Every accepted click logs `steam-url:` then `click-bridge:`. No line means
  the OS action never reached Steam or the frontend is not running.
- **Never fire `TestIncomingVoiceChat`.** It never resolves, and every later
  toast queues behind it until Steam restarts.
- No `dev-fire:` line means the devFire toggle is off; `dev-fire:` without
  `from-toast` means one of Steam's own gates ate the toast.
- The only self-service real event is a download completing:
  `steam steam://uninstall/1073390 && steam steam://install/1073390`. Design
  captures so one real notification yields everything.

## Conventions

- **Mirror Steam, do not invent.** A click that does nothing is correct when
  Steam's own toast does nothing. Cite the observation or Steam code path
  behind every route.
- **Prefer the React path over the notification feed:** the feed misses types.
- **Durable routing depends on the generated decode** (`bun run build`
  regenerates it); a type absent from the catalog opens Steam generally.
- **Edit files directly, and verify the edit landed.** Positional splices and
  loose regexes have silently dropped edits.
