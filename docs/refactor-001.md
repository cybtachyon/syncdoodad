# Refactor review 001 — TASK-008 (review of TASK-001..007)

Scope: every file touched by the first 7 commits (`f52f927`..`b369703`),
checked against the eight risk categories in
`PLAN-syncdoodad-TASK-008-refactor-review.md`. Each finding below was
either **resolved** in this task's commit or **accepted** with a
rationale. No working module was rewritten wholesale; later-task
modules (WoW plugin, NSH host, CLI) did not exist yet, so nothing was
pre-emptively restructured for them.

## 1. Multiple sources of truth

- **Poll-interval default `1000` in three places** — RESOLVED.
  `src/engine/watchdog.ts` and `src/engine/supervisor.ts` (twice)
  each hardcoded `1000`. Now all use the new
  `DEFAULT_POLL_INTERVAL_MS` in `src/core/time.ts`.
- **`getEvents` long-poll timeout defaults (30 vs 5)** — RESOLVED
  (named, difference documented). `SyncthingClient.getEvents` now
  uses `DEFAULT_EVENTS_TIMEOUT_SEC` (30, in `src/syncthing/client.ts`);
  the supervisor's event loop uses the new exported
  `DEFAULT_EVENT_POLL_TIMEOUT_SEC` (5, in `src/engine/supervisor.ts`).
  The difference is deliberate (the loop re-polls on the poll
  interval and should not park behind one long poll) and is now
  recorded in both doc comments instead of living as two bare
  literals.
- **TS/Rust mirrors (`nshm:lua`, `nshm:machine`, `nshm:saves`)** —
  ACCEPTED. The Rust crate is a std-only mirror of the TS reference
  against shared golden fixtures (`test/fixtures/lua/`); a single
  cross-language source of truth is impossible without a shared
  code generator, which the architecture does not have. The shared
  constants that matter are named identically in both (`MAX_LUA_FILE_BYTES`,
  `LUA_BLOB_FORMAT`, machine-id length — now `MACHINE_ID_HEX_LENGTH`
  in both, replacing bare `16`/`[..16]`), and the fallback
  resolution is named in both (`FALLBACK_RESOLUTION` /
  `FALLBACK_RESOLUTION_WIDTH`/`_HEIGHT`).

## 2. Duplicate code

- **`debounce()` / shared-key merge** — RESOLVED.
  `src/lua/blob.ts` and `ext/src/lua.rs` each implemented the same
  shared-key merge logic twice (once inside `mergeTables` /
  `merge_tables`, once in the top-level `patchKeys` / `patch_keys`
  loop: ignore check, recursive table merge, `nil` handling,
  clone-incoming). Both now call one `mergeSharedValue` /
  `merge_shared_value` helper.
- **`SyncthingSupervisor.waitForConfig` / `waitHealthy`** — RESOLVED.
  Two near-identical poll-until-deadline loops now share a private
  `waitFor(timeoutMessage, attempt)` helper; the callers differ only
  in their probe. The win/unix `killChild` branches also share a
  `killChildDirectly` fallback helper.
- **`assertWithinBudget` double-encoded the source** — RESOLVED.
  `src/lua/parser.ts` now encodes once and reuses the byte length.
- **Repeated `Math.max(0, ms)` clamps in `SystemClock`/`FakeClock`** —
  RESOLVED via a shared `clampDelay` helper in `src/core/time.ts`.
- **Injectable-`defaultFs` / `reportError` / self-rescheduling poll
  patterns repeated across modules** — ACCEPTED. Each `defaultFs`
  is a different injectable surface (atomic writes, lock file, jail,
  snapshots); the `reportError` guards are two lines each over
  different context types, and the `void poll().then(schedule)`
  pattern is guarded by each loop's own never-rejects contract
  (`pollOnce`, `pollEvents`). Extracting them would add indirection
  without removing behaviour.
- **Parser's local `addEntry` vs `luaTableSet` (`src/lua/types.ts`)**
  — ACCEPTED (divergence, not just duplication). `addEntry` drops a
  `nil` field without deleting a prior duplicate key; `luaTableSet`
  deletes on `null`. Changing the parser would alter SavedVariables
  semantics that no test currently pins; flagged for TASK-009 if a
  fixture needs it. Do not "unify" without a behaviour decision.

## 3. Bloaters

- **`ext/src/lua.rs` (~3000 lines, one file)** — ACCEPTED, deferred.
  It is the single std-only crate file per capability module
  (`saves.rs`, `machine.rs` are separate), with tests colocated.
  Splitting it into lexer/parser/serializer files is purely
  mechanical, high-churn, and behaviour-neutral; the guardrails
  forbid wholesale rewrites. Revisit only if TASK-009/010 need to
  touch it for a real reason.
- **`src/lua/parser.ts` state machine, `Supervisor` constructor,
  `Watchdog.pollOnceInternal`** — ACCEPTED. Each is one coherent
  responsibility (parse loop / watchdog wiring / state transition)
  with the control flow documented; splitting would scatter the
  invariants.

## 4. Data clumps

- **`IgnorePattern.raw` (TS `src/lua/blob.ts`)** — RESOLVED. Stored
  but never read after parsing (the Rust version never had it);
  dropped. `IgnorePattern` is now just `segments`.
- **Options objects (`WatchdogOptions`, `SupervisorOptions`,
  `SyncthingSupervisorOptions`, …), `WatchdogErrorContext`,
  `SupervisorErrorContext`, `ParsedSyncthingConfig`** — ACCEPTED.
  These are the intended clump containers: structured, named, and
  each field is consumed by exactly one subsystem. `ParsedSyncthingConfig`'s
  derived `baseUrl`/`guiAddress` are convenience views of the parsed
  `<gui>` address, built once at startup.
- **`ProcessInfo.commandLine`** — ACCEPTED. Preserved verbatim from
  `ps` output alongside the parsed `args` (matching uses `args`);
  it is part of the source's observable record and the fixtures pin
  it. Not dead code — it is copied defensively by `FakeProcessSource`.

## 5. Shotgun edits

- **None found** — ACCEPTED (no change). `git show --stat` for all
  7 commits: each is one cohesive feature plus a one-line
  `PLAN-syncdoodad.md` checkbox and a barrel export in `src/index.ts`.
  No singular change touches unrelated modules; there is no shared
  helper edited in many places at once.

## 6. Feature envy

- **None found** — ACCEPTED (no change). Spot-checked the
  largest cross-module consumers: `Supervisor` drives `Watchdog`
  (composition — it owns the lifecycle), `SyncthingSupervisor.ensureFolder`
  works on its own client's config (its responsibility), and
  `src/lua/blob.ts` merge code manipulates only its own `LuaTable`
  types via `src/lua/types.ts` helpers. No method spends >50% of
  its body manipulating a foreign class.

## 7. Magic numbers

- RESOLVED: `1000` poll defaults → `DEFAULT_POLL_INTERVAL_MS`;
  `15_000`/`5_000`/`100` in `src/syncthing/supervisor.ts` →
  named module constants; `30` → `DEFAULT_EVENTS_TIMEOUT_SEC`;
  `500` response-body cap → `MAX_RESPONSE_BODY_CHARS`;
  lock retry `3` → `MAX_ACQUIRE_ATTEMPTS`; port `65535` →
  `MAX_PORT`; machine-id `16` → `MACHINE_ID_HEX_LENGTH` (TS + Rust).
- ACCEPTED: ASCII control boundaries `0x20`/`0x7f` and the
  3-digit `\ddd` escape in `src/lua/serializer.ts` (self-evident
  constants, documented in the module header), `1920×1080` fallback
  (now named in both languages), and `24 * 60 * 60 * 1000` (already
  the named `DEFAULT_STALE_AFTER_MS`).

## 8. Overengineering

- **Single-line aliases** (`Mutex.withLock`, `JailedFs.resolveWithin`,
  `normalizeEvents`, `getMachineContext`) — ACCEPTED, deliberately
  kept. They are public, documented API names (the Rust mirror uses
  `resolve_within`; later tasks TASK-009/011 may consume them), and
  deleting a stable alias to save one line would be churn, not
  simplification. Revisit only if a later task shows they are
  unused after the plugin/CLI lands.
- **`debounce()` timer-path rejection (TASK-007 flag)** — RESOLVED.
  `debounce()` now takes an optional `onError`: timer-path
  rejections are routed to it (guarded against a throwing handler)
  and swallowed when absent instead of becoming unhandled
  rejections; `flush()` still rejects to its awaiter. `Watchdog`
  passes `onError` routing to phase `"callback"` as a safety net
  behind its already-catching handler. Covered by three new tests
  in `test/time.test.ts`. Note: callers whose debounced function
  can fail must supply `onError` (or use `flush()`) — this is now
  documented on `debounce()`.

## Pre-existing issues discovered (not fixed here)

- `Watchdog.stop()` does not bump `epoch`, so an in-flight
  `extract()` started before `stop()` can still complete (and
  unpause) afterwards. Pre-existing; no test pins it. Consider
  bumping `epoch` in `stop()` when TASK-009 wires the supervisor.
- `src/lua/config.ts` `unquote()` applies `\"` → `"` before
  `\\` → `\`; the current tests pass, but the ordering is
  fragile for inputs mixing escaped backslashes and quotes.
  Left untouched (behaviour unpinned); add a golden case before
  changing.
- `ext/src/machine.rs` `machine_id()` hashes the *raw* (untrimmed)
  override when it is whitespace-only, matching the TS
  implementation and its test. Intentional parity, recorded here
  so it is not "fixed" in one language only.

## Gates

Re-run after all changes above: `pnpm run check`, `pnpm test`,
`pnpm run lint`, `cargo test` (in `ext/`), `prek run --all-files`.
