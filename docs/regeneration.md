# Regenerating the schema and catalog

```sh
bun run gen            # vendor/*.proto -> frontend/generated/notifications.ts
                       # (bun run build runs this first)
bun run proto:check    # fail when Valve's upstream proto drifted
bun run proto:update   # take the upstream proto; an intentional schema change
bun run gen:table      # regenerate docs/notification-types.md; fails when
                       # the catalog prose disagrees with frontend/routes.ts
```

The provenance of the vendored proto is `vendor/PROVENANCE.json`.

## Restoring from the backup branch

`backup/routing-catalog` (pinned at 21f731f) holds the pre-replay catalog and
schema. The current files are adapted to the versioned click envelope and
the ffi bridge, so restore single files and re-wire, never in bulk:

```sh
git restore --source backup/routing-catalog -- frontend/routes.ts frontend/urlstore.ts
git restore --source backup/routing-catalog -- vendor tools/gen-proto.mjs tools/proto.mjs tools/proto-sync.mjs
```

Without the generated decoder, client fields lose their names and durable
routes cannot be derived; exact replay still works within a session, and
mismatch and restart fallback fail closed. Why the hybrid needs both halves:
`docs/decisions/click-replay.md`.
