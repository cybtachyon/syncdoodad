/**
 * Staging sidecar metadata (`<file>.meta.json`).
 *
 * Every staged file carries a sidecar with a monotonic UTC
 * `exportedAt` + `machineId` so inject can apply latest-wins without
 * trusting file mtimes alone (Syncthing preserves mtimes, but a
 * local file's mtime may predate its last export). When no local
 * meta exists, inject falls back to the local file's mtime.
 *
 * Meta is also mirrored next to the game file's logical location
 * under `app_data/wow/local-meta/` (outside Syncthing) after a
 * successful inject, so staleness checks survive staging churn.
 */
import { createHash } from "node:crypto";

import { InvalidArgumentError } from "../../src/core/errors.js";
import type { SyncClass } from "./discover.js";

/** Suffix appended to a staged file's name for its sidecar. */
export const META_SUFFIX = ".meta.json";

export interface StageMeta {
  /** ISO-8601 UTC timestamp of the extract. */
  exportedAt: string;
  /** Machine that produced the export. */
  machineId: string;
  /** Plugin id; always `"wow"` for this plugin. */
  pluginId: string;
  /** Flavor the file came from, e.g. `_retail_`. */
  flavor: string;
  /** Path relative to the flavor directory, `/`-separated. */
  sourceRelativePath: string;
  /** SHA-256 hex of the staged file bytes. */
  sha256: string;
  /** Classification at extract time. */
  class: SyncClass;
  /** Owning add-on directory name, when known. */
  addon?: string;
  /** Top-level variable names present in the staged file. */
  topLevelVars: string[];
  /** Class B merge ignore paths (empty for Class A / plain files). */
  machineIgnorePaths: string[];
}

export function sha256Hex(data: Uint8Array): string {
  return createHash("sha256").update(data).digest("hex");
}

export function isStageMeta(value: unknown): value is StageMeta {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record["exportedAt"] === "string" &&
    Number.isFinite(Date.parse(record["exportedAt"] as string)) &&
    typeof record["machineId"] === "string" &&
    typeof record["pluginId"] === "string" &&
    typeof record["flavor"] === "string" &&
    typeof record["sourceRelativePath"] === "string" &&
    typeof record["sha256"] === "string" &&
    (record["class"] === "A" || record["class"] === "B" || record["class"] === "file") &&
    Array.isArray(record["topLevelVars"]) &&
    (record["topLevelVars"] as unknown[]).every((entry) => typeof entry === "string") &&
    Array.isArray(record["machineIgnorePaths"]) &&
    (record["machineIgnorePaths"] as unknown[]).every((entry) => typeof entry === "string")
  );
}

/** Parse and validate a sidecar; throws {@link InvalidArgumentError} when malformed. */
export function parseStageMeta(raw: string): StageMeta {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new InvalidArgumentError("stage meta is not valid JSON", { cause: error });
  }
  if (!isStageMeta(parsed)) {
    throw new InvalidArgumentError("stage meta has an invalid shape");
  }
  const meta: StageMeta = {
    exportedAt: parsed.exportedAt,
    machineId: parsed.machineId,
    pluginId: parsed.pluginId,
    flavor: parsed.flavor,
    sourceRelativePath: parsed.sourceRelativePath,
    sha256: parsed.sha256,
    class: parsed.class,
    topLevelVars: [...parsed.topLevelVars],
    machineIgnorePaths: [...parsed.machineIgnorePaths],
  };
  if (typeof parsed["addon"] === "string" && parsed["addon"] !== "") {
    meta.addon = parsed["addon"];
  }
  return meta;
}

/**
 * Compute an `exportedAt` that is strictly greater than `previous`
 * (when one exists) — the monotonic check. A stale or equal clock
 * value is bumped by 1 ms so re-extracts always win latest-wins
 * against their own previous staging.
 */
export function monotonicExportedAt(nowMs: number, previous?: string): string {
  if (previous !== undefined) {
    const previousMs = Date.parse(previous);
    if (Number.isFinite(previousMs) && previousMs >= nowMs) {
      return new Date(previousMs + 1).toISOString();
    }
  }
  return new Date(nowMs).toISOString();
}

/** Meta file path (root-relative) for a staged file path. */
export function metaPathFor(stagedRelative: string): string {
  return `${stagedRelative}${META_SUFFIX}`;
}

/** Staged file path for a meta file path, or `undefined` when not a meta. */
export function stagedPathForMeta(metaRelative: string): string | undefined {
  return metaRelative.endsWith(META_SUFFIX)
    ? metaRelative.slice(0, -META_SUFFIX.length)
    : undefined;
}

/** App-data (local) meta path for a flavor + flavor-relative source path. */
export function localMetaRelative(flavor: string, sourceRelativePath: string): string {
  return `wow/local-meta/${flavor}/${sourceRelativePath}${META_SUFFIX}`;
}
