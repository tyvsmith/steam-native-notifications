---
name: offline-validate
description: The no-Steam validation gate — typecheck, build, backend and frontend tests. Run before claiming any change works, before committing, and after ANY edit to frontend/, backend/main.lua, or tools/notify-action. Triggers - "run the tests", "does it build", "validate this change".
---

All commands run from the repo root. Generate current assets, typecheck, test and pack without installation.

```sh
bun run gen          # regenerate the notification schema
bun run typecheck
bun run test
mkdir -p dist && ./node_modules/.bin/starlight pack -o dist  # pack without changing the live plugin
```

CI also packs a bare checkout with `--release --source-commit` before
installing anything; a clean clone reproduces it:

```sh
sl=$PWD/node_modules/.bin/starlight d=$(mktemp -d) && git clone -q . "$d" &&
  (cd "$d" && mkdir dist && "$sl" pack -o dist --release --source-commit "$(git rev-parse HEAD)" && "$sl" verify dist/*.star)
```

## What each proves, and what it does not

- **A green build proves very little.** Five runtime failures in this project
  were undefined names or nil globals the bundler emitted happily (two
  `PLUGIN_DIR` bugs, `toBase64`, `notificationFromToast`, `JSON.stringify` on a
  BigInt in a debug log). `tsc` catches the TS name errors; nothing catches a
  Lua nil global except `tools/test-backend`.
- **`tools/test-backend`** (runs under `luajit`, Millennium's Lua runtime, so
  5.4-only code fails here) exercises backend/main.lua with
  Millennium stubbed (config, assets, fs; the runtime cache directory is a
  throwaway under mktemp), plus notify-action's exposed seams (`--notification-url`,
  `--escape-markup`, `--resolve-icon`) with notify-send/gdbus shimmed.
  Output ends `PASS` or `N FAILED`.
- **`tools/frontend.test.ts`** loads the Millennium-free frontend subgraph and
  locks the toast decode (notification.ts) and the click chooser (choose.ts):
  the twin/sole/refuse rules that keep a replayed click from ever running the
  wrong handler. **Never loosen a refusal fixture** — the refusals encode the
  measured toast-slot leak (docs/experiments/click-replay.md, "Build-out
  incidents").

## The gate is necessary, not sufficient

The replay walk and the invoke touch live React fibers and Steam stores that
exist only in the running client. Passing everything above says nothing
about behaviour there (stale bundle, Steam gates, focus rules). Behaviour
claims still require the `live-verify` skill.
