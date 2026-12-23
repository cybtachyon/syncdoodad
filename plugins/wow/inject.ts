/**
 * Staging → game injection.
 *
 * For each staged file + `.meta.json` sidecar:
 * - **Staleness:** incoming `exportedAt` older than (or equal to)
 *   the local meta's `exportedAt` — or, when no local meta exists,
 *   the local file's mtime — is dropped silently (`stale-dropped`).
 * - **Class A:** replace wholesale (atomically), then delete
 *   `.sync-conflict-*` siblings in the target directory.
 * - **Class B (Lua):** `patchKeys` with the add-on's
 *   `machineIgnorePaths` so local machine values win; preserved
 *   local values are recorded in machine overrides outside
 *   Syncthing. When no local file exists, the incoming file is
 *   copied and any stored overrides for this machine are reapplied.
 * - **Class B (`Config.wtf`):** incoming values win except `SET gx*`
 *   directives, whose local values are preserved (and recorded in
 *   machine overrides).
 * - **Plain files:** latest-wins copy only.
 *
 * All writes are atomic; the caller (supervisor, TASK-007)
 * snapshots inject targets first via `getInjectTargets()`. A
 * missing flavor directory or missing add-on file never aborts the
 * rest of the inject.
 */
import { extractKeys, patchKeys } from "../../src/lua/blob.js";
import { parseLua } from "../../src/lua/parser.js";
import { serializeLua } from "../../src/lua/serializer.js";
import {
  getConfigValue,
  parseConfigWtf,
  serializeConfigWtf,
  setConfigValue,
} from "../../src/lua/config.js";
import {
  cloneLuaValue,
  isLuaTable,
  luaTableGet,
  luaTableSet,
  type LuaTable,
  type LuaValue,
} from "../../src/lua/types.js";
import { isConfigWtf } from "./classify.js";
import type { WowJail } from "./jailed-fs.js";
import {
  localMetaRelative,
  parseStageMeta,
  sha256Hex,
  stagedPathForMeta,
  type StageMeta,
} from "./meta.js";
import type { WowSettings } from "./settings.js";

export interface InjectDeps {
  jail: WowJail;
  /** Absolute WoW install root containing flavor directories. */
  installRoot: string;
  settings: WowSettings;
  machineId: string;
  /** Current time in ms; defaults to `Date.now`. Injectable for tests. */
  now?: () => number;
}

export interface InjectReport {
  /** Files accepted and written (copy or merge). */
  applied: number;
  /** Incoming files dropped because they were not newer than local. */
  staleDropped: number;
  /** Staged entries skipped (malformed meta, missing flavor, …). */
  skipped: number;
  /** `.sync-conflict-*` siblings removed after Class A replaces. */
  conflictsRemoved: number;
  /** Concrete dot-paths where a local Class B value was preserved. */
  preservedPaths: string[];
  /** `sourceRelativePath`s whose flavor directory is missing locally. */
  missingTargets: string[];
}

const CONFIG_OVERRIDE_KEY = "__config__";
const CONFLICT_MARKER = ".sync-conflict-";

function emptyReport(): InjectReport {
  return {
    applied: 0,
    staleDropped: 0,
    skipped: 0,
    conflictsRemoved: 0,
    preservedPaths: [],
    missingTargets: [],
  };
}

function isConfigPath(sourceRelativePath: string): boolean {
  return isConfigWtf(sourceRelativePath.split("/").pop() ?? "");
}

async function readLocalExportedAt(deps: InjectDeps, meta: StageMeta): Promise<string | undefined> {
  try {
    const raw = await deps.jail.readFile(
      "app_data",
      localMetaRelative(meta.flavor, meta.sourceRelativePath),
    );
    return parseStageMeta(raw.toString("utf8")).exportedAt;
  } catch {
    // No local meta: fall back to the local file's mtime below.
  }
  const localStat = await deps.jail.stat("wow", `${meta.flavor}/${meta.sourceRelativePath}`);
  return localStat !== undefined ? new Date(localStat.mtimeMs).toISOString() : undefined;
}

async function writeLocalMeta(deps: InjectDeps, meta: StageMeta): Promise<void> {
  await deps.jail.writeJsonAtomic(
    "app_data",
    localMetaRelative(meta.flavor, meta.sourceRelativePath),
    meta,
  );
}

async function removeConflictSiblings(
  deps: InjectDeps,
  flavor: string,
  sourceRelativePath: string,
): Promise<number> {
  const parent = sourceRelativePath.split("/").slice(0, -1).join("/");
  const dirRel = parent === "" ? flavor : `${flavor}/${parent}`;
  let entries: string[];
  try {
    entries = await deps.jail.readdir("wow", dirRel);
  } catch {
    return 0;
  }
  let removed = 0;
  for (const entry of entries) {
    if (!entry.includes(CONFLICT_MARKER)) continue;
    const childRel = parent === "" ? `${flavor}/${entry}` : `${flavor}/${parent}/${entry}`;
    const stat = await deps.jail.stat("wow", childRel);
    if (stat?.isFile()) {
      await deps.jail.remove("wow", childRel);
      removed++;
    }
  }
  return removed;
}

/* ------------------------------------------------------------------ */
/* Machine overrides (app_data, outside Syncthing)                     */
/* ------------------------------------------------------------------ */

interface MachineOverridesFile {
  version: 1;
  machineId: string;
  updatedAt: string;
  /** Keyed by `${flavor}:${sourceRelativePath}`, then dot-path. */
  overrides: Record<string, Record<string, unknown>>;
}

function overridesRelative(machineId: string): string {
  return `wow/machine-overrides/${machineId}.json`;
}

async function readOverrides(deps: InjectDeps): Promise<MachineOverridesFile> {
  try {
    const parsed: unknown = JSON.parse(
      (await deps.jail.readFile("app_data", overridesRelative(deps.machineId))).toString("utf8"),
    );
    if (
      typeof parsed === "object" &&
      parsed !== null &&
      (parsed as Record<string, unknown>)["version"] === 1 &&
      isRecord((parsed as Record<string, unknown>)["overrides"])
    ) {
      return parsed as unknown as MachineOverridesFile;
    }
  } catch {
    // No (or corrupt) overrides file: start fresh.
  }
  return { version: 1, machineId: deps.machineId, updatedAt: "", overrides: {} };
}

async function writeOverrides(deps: InjectDeps, file: MachineOverridesFile): Promise<void> {
  file.updatedAt = new Date((deps.now ?? Date.now)()).toISOString();
  await deps.jail.writeJsonAtomic("app_data", overridesRelative(deps.machineId), file);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Encode a Lua value as JSON (tables become `{"$luaTable": [[key, value], ...]}`). */
export function encodeLuaValue(value: LuaValue): unknown {
  if (!isLuaTable(value)) return value;
  return {
    $luaTable: value.entries.map(([key, entryValue]) => [key, encodeLuaValue(entryValue)]),
  };
}

/** Decode a value produced by {@link encodeLuaValue} back into a Lua value. */
export function decodeLuaValue(value: unknown): LuaValue | undefined {
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    return value;
  }
  if (value === null) return null;
  if (isRecord(value) && Array.isArray(value["$luaTable"])) {
    const entries: [string | number, LuaValue][] = [];
    for (const entry of value["$luaTable"] as unknown[]) {
      if (!Array.isArray(entry) || entry.length !== 2) return undefined;
      const [key, raw] = entry as [unknown, unknown];
      if (typeof key !== "string" && typeof key !== "number") return undefined;
      const decoded = decodeLuaValue(raw);
      if (decoded === undefined) return undefined;
      entries.push([key, decoded]);
    }
    return { entries };
  }
  return undefined;
}

function lookupLuaPath(source: string, dotPath: string): LuaValue | undefined {
  let current: LuaValue | undefined;
  let parsed;
  try {
    parsed = parseLua(source);
  } catch {
    return undefined;
  }
  const segments = dotPath.split(".");
  const first = parsed.variables.find((variable) => variable.name === segments[0]);
  if (first === undefined) return undefined;
  current = first.value;
  for (const segment of segments.slice(1)) {
    if (!isLuaTable(current)) return undefined;
    current = luaTableGet(current, segment);
    if (current === undefined) return undefined;
  }
  return cloneLuaValue(current);
}

function setLuaPath(source: string, dotPath: string, value: LuaValue): string | undefined {
  let parsed;
  try {
    parsed = parseLua(source);
  } catch {
    return undefined;
  }
  const segments = dotPath.split(".");
  let variable = parsed.variables.find((entry) => entry.name === segments[0]);
  if (variable === undefined) {
    variable = { name: segments[0] as string, value: { entries: [] } };
    parsed.variables.push(variable);
  }
  if (!isLuaTable(variable.value)) {
    variable.value = { entries: [] };
  }
  let table: LuaTable = variable.value;
  for (const segment of segments.slice(1, -1)) {
    const existing = luaTableGet(table, segment);
    if (existing !== undefined && isLuaTable(existing)) {
      table = existing;
    } else {
      const created: LuaTable = { entries: [] };
      luaTableSet(table, segment, created);
      table = created;
    }
  }
  luaTableSet(table, segments[segments.length - 1] as string, cloneLuaValue(value));
  return serializeLua(parsed);
}

function applyLuaOverrides(source: string, record: Record<string, unknown>): string {
  let current = source;
  for (const [dotPath, encoded] of Object.entries(record)) {
    if (dotPath === CONFIG_OVERRIDE_KEY) continue;
    const decoded = decodeLuaValue(encoded);
    if (decoded === undefined) continue;
    const next = setLuaPath(current, dotPath, decoded);
    if (next !== undefined) current = next;
  }
  return current;
}

async function capturePreservedOverrides(
  deps: InjectDeps,
  meta: StageMeta,
  localSource: string,
  preservedPaths: readonly string[],
): Promise<void> {
  if (preservedPaths.length === 0) return;
  const file = await readOverrides(deps);
  const sourceKey = `${meta.flavor}:${meta.sourceRelativePath}`;
  const record: Record<string, unknown> = { ...(file.overrides[sourceKey] ?? {}) };
  let captured = false;
  for (const dotPath of preservedPaths) {
    const value = lookupLuaPath(localSource, dotPath);
    if (value !== undefined) {
      record[dotPath] = encodeLuaValue(value);
      captured = true;
    }
  }
  if (!captured) return;
  file.overrides[sourceKey] = record;
  await writeOverrides(deps, file);
}

async function storedOverridesFor(
  deps: InjectDeps,
  meta: StageMeta,
): Promise<Record<string, unknown> | undefined> {
  const file = await readOverrides(deps);
  return file.overrides[`${meta.flavor}:${meta.sourceRelativePath}`];
}

/* ------------------------------------------------------------------ */
/* Per-class injectors                                                 */
/* ------------------------------------------------------------------ */

async function injectPlainOrClassA(
  deps: InjectDeps,
  meta: StageMeta,
  incoming: Buffer,
  localRel: string,
  report: InjectReport,
): Promise<void> {
  const localStat = await deps.jail.stat("wow", localRel);
  if (localStat?.isFile()) {
    const localBytes = await deps.jail.readFile("wow", localRel);
    if (sha256Hex(localBytes) === meta.sha256) {
      // Already current: no write, but advance the local meta.
      await writeLocalMeta(deps, meta);
      report.applied++;
      if (meta.class === "A") {
        report.conflictsRemoved += await removeConflictSiblings(
          deps,
          meta.flavor,
          meta.sourceRelativePath,
        );
      }
      return;
    }
  }
  await deps.jail.writeAtomic("wow", localRel, incoming);
  await writeLocalMeta(deps, meta);
  report.applied++;
  if (meta.class === "A") {
    report.conflictsRemoved += await removeConflictSiblings(
      deps,
      meta.flavor,
      meta.sourceRelativePath,
    );
  }
}

async function injectConfigWtf(
  deps: InjectDeps,
  meta: StageMeta,
  incoming: Buffer,
  localRel: string,
  report: InjectReport,
): Promise<void> {
  const incomingText = incoming.toString("utf8");
  const localStat = await deps.jail.stat("wow", localRel);
  if (localStat?.isFile()) {
    const localText = (await deps.jail.readFile("wow", localRel)).toString("utf8");
    const merged = parseConfigWtf(incomingText);
    const localFile = parseConfigWtf(localText);
    const gxKeys = new Set<string>();
    for (const line of localFile.lines) {
      if (line.kind === "set" && line.key.startsWith("gx")) gxKeys.add(line.key);
    }
    // Local gx* values win; everything else takes the incoming value.
    const preserved: string[] = [];
    for (const key of gxKeys) {
      const localValue = getConfigValue(localFile, key);
      const incomingValue = getConfigValue(merged, key);
      if (localValue !== undefined && incomingValue !== undefined && localValue !== incomingValue) {
        preserved.push(key);
        setConfigValue(merged, key, localValue);
      }
    }
    const serialized = serializeConfigWtf(merged);
    if (serialized !== incomingText) {
      await deps.jail.writeAtomic("wow", localRel, serialized);
    }
    if (preserved.length > 0) {
      report.preservedPaths.push(...preserved);
      const file = await readOverrides(deps);
      const sourceKey = `${meta.flavor}:${meta.sourceRelativePath}`;
      const record: Record<string, unknown> = { ...(file.overrides[sourceKey] ?? {}) };
      const configRecord: Record<string, unknown> = isRecord(record[CONFIG_OVERRIDE_KEY])
        ? { ...(record[CONFIG_OVERRIDE_KEY] as Record<string, unknown>) }
        : {};
      for (const key of gxKeys) {
        const value = getConfigValue(localFile, key);
        if (value !== undefined) configRecord[key] = value;
      }
      record[CONFIG_OVERRIDE_KEY] = configRecord;
      file.overrides[sourceKey] = record;
      await writeOverrides(deps, file);
    }
    await writeLocalMeta(deps, meta);
    report.applied++;
    return;
  }
  // No local Config.wtf: copy incoming, then reapply stored gx* values.
  let text = incomingText;
  const stored = await storedOverridesFor(deps, meta);
  const storedConfig = isRecord(stored?.[CONFIG_OVERRIDE_KEY])
    ? (stored[CONFIG_OVERRIDE_KEY] as Record<string, unknown>)
    : undefined;
  if (storedConfig !== undefined && Object.keys(storedConfig).length > 0) {
    const parsed = parseConfigWtf(text);
    for (const [key, value] of Object.entries(storedConfig)) {
      if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
        setConfigValue(parsed, key, value);
        report.preservedPaths.push(key);
      }
    }
    text = serializeConfigWtf(parsed);
  }
  await deps.jail.writeAtomic("wow", localRel, text);
  await writeLocalMeta(deps, meta);
  report.applied++;
}

async function injectClassBLua(
  deps: InjectDeps,
  meta: StageMeta,
  incoming: Buffer,
  localRel: string,
  report: InjectReport,
): Promise<void> {
  const localStat = await deps.jail.stat("wow", localRel);
  if (!localStat?.isFile()) {
    // No local file: copy incoming, then reapply stored overrides.
    let text = incoming.toString("utf8");
    const stored = await storedOverridesFor(deps, meta);
    if (stored !== undefined && Object.keys(stored).length > 0) {
      const reapplied = applyLuaOverrides(text, stored);
      if (reapplied !== text) {
        report.preservedPaths.push(
          ...Object.keys(stored).filter((key) => key !== CONFIG_OVERRIDE_KEY),
        );
        text = reapplied;
      }
    }
    await deps.jail.writeAtomic("wow", localRel, text);
    await writeLocalMeta(deps, meta);
    report.applied++;
    return;
  }
  const localText = (await deps.jail.readFile("wow", localRel)).toString("utf8");
  const incomingText = incoming.toString("utf8");
  let merged: string;
  try {
    const blob = extractKeys(incomingText, meta.topLevelVars, { machineId: meta.machineId });
    const result = patchKeys(localText, blob, meta.machineIgnorePaths);
    merged = result.source;
    if (result.preservedPaths.length > 0) {
      report.preservedPaths.push(...result.preservedPaths);
      await capturePreservedOverrides(deps, meta, localText, result.preservedPaths);
    }
  } catch {
    // Unparseable local or incoming file: fall back to wholesale copy.
    merged = incomingText;
  }
  if (merged !== localText) {
    await deps.jail.writeAtomic("wow", localRel, merged);
  }
  await writeLocalMeta(deps, meta);
  report.applied++;
}

/** Run a full inject: staging → game for every staged meta. */
export async function injectWow(deps: InjectDeps): Promise<InjectReport> {
  const report = emptyReport();
  const stagedFiles = await deps.jail.walkFiles("staging", "");
  const metaRelatives = stagedFiles
    .filter((rel) => rel.endsWith(".meta.json"))
    .filter((rel) => {
      const staged = stagedPathForMeta(rel);
      return staged !== undefined && !staged.split("/").pop()?.includes(CONFLICT_MARKER);
    })
    .sort();
  for (const metaRelative of metaRelatives) {
    const stagedRelative = stagedPathForMeta(metaRelative) as string;
    let meta: StageMeta;
    try {
      meta = parseStageMeta(
        (await deps.jail.readFile("staging", metaRelative)).toString("utf8"),
      );
    } catch {
      report.skipped++;
      continue;
    }
    const flavorStat = await deps.jail.stat("wow", meta.flavor);
    if (!flavorStat?.isDirectory()) {
      report.missingTargets.push(meta.sourceRelativePath);
      report.skipped++;
      continue;
    }
    const localRel = `${meta.flavor}/${meta.sourceRelativePath}`;
    const localExportedAt = await readLocalExportedAt(deps, meta);
    if (
      localExportedAt !== undefined &&
      Date.parse(meta.exportedAt) <= Date.parse(localExportedAt)
    ) {
      report.staleDropped++;
      continue;
    }
    let incoming: Buffer;
    try {
      incoming = await deps.jail.readFile("staging", stagedRelative);
    } catch {
      report.skipped++;
      continue;
    }
    if (isConfigPath(meta.sourceRelativePath)) {
      await injectConfigWtf(deps, meta, incoming, localRel, report);
    } else if (meta.class === "B") {
      await injectClassBLua(deps, meta, incoming, localRel, report);
    } else {
      await injectPlainOrClassA(deps, meta, incoming, localRel, report);
    }
  }
  report.preservedPaths = [...new Set(report.preservedPaths)];
  return report;
}
