# Phase 4 — Legacy Execution Deprecation Guards

This phase blocks accidental execution through non-canonical trade paths.

## Canonical execution path

Production execution path is **dashboard/server.js**.

## Guard 1: `auto-trader-daemon.js` blocked by default

`auto-trader-daemon.js` is now treated as legacy.

It will exit immediately unless **both** are provided:

- `ALLOW_LEGACY_AUTO_TRADER=true`
- CLI flag `--allow-legacy`

Example (intentional legacy run):

```bash
ALLOW_LEGACY_AUTO_TRADER=true node auto-trader-daemon.js --daemon --allow-legacy
```

## Guard 2: `src/agents/execution-agent.js` live execution gate

`execution-agent` still supports dry-run by default, but live order submission is blocked unless explicitly allowed.

Live execution is blocked when all are true:

- `ctx.dryRun === false` (live requested)
- `ENFORCE_CANONICAL_PATH=true` (default)
- `CANONICAL_EXECUTOR != "agents"` (default is `dashboard`)
- no explicit override (`ALLOW_LEGACY_AGENT_EXECUTION=true` or `ctx.allowLegacyExecution=true`)

## Related env toggles

- `CANONICAL_EXECUTOR=dashboard`
- `ENFORCE_CANONICAL_PATH=true`
- `ALLOW_LEGACY_AUTO_TRADER=false`
- `ALLOW_LEGACY_AGENT_EXECUTION=false`

## Intent

- Keep one production route for order placement
- Prevent accidental duplicate order paths
- Force explicit operator intent for any legacy execution path
