# TASK-004 — Lua SavedVariables surgeon (TS reference)

## Objective
Parse/serialize WoW SavedVariables `.lua` (Lua 5.1 table syntax) and provide
the `nshm:lua` contract: `extractKeys(file, topLevelVars[]) -> StagingBlob`
and `patchKeys(targetFile, incomingBlob, ignoreKeyPaths[])`, in a
streaming-friendly, budget-aware implementation. This TS version is the
reference implementation; TASK-005 mirrors its contract in Rust against
shared golden fixtures.

## Work (under `src/lua/`)
- Parser for: table constructors `{...}`, string keys `["k"] = v` and
  `key = v`, array positional entries, nested tables, numbers (int/float,
  hex), strings (single/double quotes, escapes `\n \t \\ \" \' \ddd`),
  `true/false/nil`, `--` line comments, `--[[ ]]` block comments,
  trailing commas, multiple top-level assignments `Name = {...}` and
  `local`? (SavedVariables are global assignments only — reject `local` and
  function calls with a clear parse error, not silent corruption).
- Value model: `LuaValue = string | number | boolean | null | LuaTable`;
  `LuaTable` preserves insertion order of keys (array-like `entries: [key,
  value][]` where numeric keys are numbers). Do NOT convert to plain JS
  objects (loses order and `nil` semantics).
- Serializer: deterministic, stable key ordering as parsed, string escaping,
  `nil` table entries omitted (as WoW does), trailing newline. Round-trip
  test: parse → serialize → parse yields deep-equal tables.
- `extractKeys(source, topLevelVars)`: returns a `StagingBlob`:
  `{ format: "syncdoodad/lua-blob@1", exportedAt, machineId, variables:
  { [name]: LuaValue } }` for only the requested top-level vars present in
  the file; missing vars reported in `missing[]`, not an error.
- `patchKeys(targetSource, blob, ignoreKeyPaths)`: deep-merge blob variables
  into target; `ignoreKeyPaths` are dot paths from the top-level variable
  (e.g. `ElvDB.profiles.*.movers` — `*` matches one segment) — local values
  win for those paths; blob-only keys are added; target-only keys preserved.
  Returns `{ source, changed, preservedPaths }`. Path matching must not
  treat `*` as crossing segments.
- `parseConfigWtf` / `serializeConfigWtf`: line-based `SET key value`
  parser preserving comments/blank lines and order; `machineIgnore` for
  `gx*` directives handled by caller via key list.
- Performance guard: reject files > 64 MiB with a clear error; parser is
  iterative (explicit stack) so deeply nested tables do not blow the JS
  call stack. Export a `MAX_LUA_FILE_BYTES` constant.
- Golden fixtures in `test/fixtures/lua/` (Auctionator-shaped,
  ElvDB-shaped with movers, Config.wtf) shared verbatim with TASK-005.

## Definition of Done
Tests: round-trips, comments, escapes, nested tables, missing-var handling,
ignore-path preservation incl. `*` segment, Config.wtf round-trip, >64 MiB
rejection, malformed input errors with line numbers. Fixture files
committed. Gates pass. Committed.
