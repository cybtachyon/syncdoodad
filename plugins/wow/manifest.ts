/**
 * WoW plugin manifest: pure, JSON-serializable data.
 *
 * The manifest is the single source of truth for the plugin's id,
 * capabilities, executable names, and flavor directory names. It is
 * validated by {@link parseManifest} before use: unknown capabilities
 * are rejected, so a manifest can never request a capability the
 * host has not defined. The shipped {@link WOW_MANIFEST} declares
 * exactly the three `nshm:*` capabilities the plugin needs
 * (`nshm:saves` for jailed I/O, `nshm:lua` for the SavedVariables
 * surgeon, `nshm:machine` for the machine fingerprint).
 *
 * Note: TASK-009 lists `_ptr_` twice among the flavors; the manifest
 * carries each flavor once.
 */
import { InvalidArgumentError } from "../../src/core/errors.js";

/** The `nshm:*` capabilities this plugin is allowed to request. */
export const WOW_CAPABILITIES = ["nshm:saves", "nshm:lua", "nshm:machine"] as const;

export type WowCapability = (typeof WOW_CAPABILITIES)[number];

export interface WowManifest {
  id: string;
  displayName: string;
  version: string;
  /** Syncthing folder id for this plugin's staging directory. */
  folderId: string;
  capabilities: WowCapability[];
  /** Executable basenames that mean "game running". */
  executables: string[];
  /** Flavor directory names (e.g. `_retail_`) under an install root. */
  flavors: string[];
}

export const WOW_MANIFEST: WowManifest = {
  id: "wow",
  displayName: "World of Warcraft",
  version: "0.1.0",
  folderId: "wow",
  capabilities: [...WOW_CAPABILITIES],
  executables: ["Wow.exe", "WowClassic.exe", "WowTweaked.exe", "wine64-preloader", "proton"],
  flavors: ["_retail_", "_classic_", "_forever_", "_ptr_", "_classic_ptr_", "_classic_era_"],
};

/** Flavor directory names, in manifest order. */
export const WOW_FLAVORS: readonly string[] = WOW_MANIFEST.flavors;

/** Executable basenames, in manifest order. */
export const WOW_EXECUTABLES: readonly string[] = WOW_MANIFEST.executables;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function requireString(record: Record<string, unknown>, field: string): string {
  const value = record[field];
  if (typeof value !== "string" || value.length === 0) {
    throw new InvalidArgumentError(`manifest.${field} must be a non-empty string`);
  }
  return value;
}

function requireStringArray(record: Record<string, unknown>, field: string): string[] {
  const value = record[field];
  if (!Array.isArray(value) || value.length === 0) {
    throw new InvalidArgumentError(`manifest.${field} must be a non-empty array of strings`);
  }
  const seen = new Set<string>();
  for (const entry of value) {
    if (typeof entry !== "string" || entry.length === 0) {
      throw new InvalidArgumentError(`manifest.${field} must contain only non-empty strings`);
    }
    if (seen.has(entry)) {
      throw new InvalidArgumentError(`manifest.${field} contains duplicate ${JSON.stringify(entry)}`);
    }
    seen.add(entry);
  }
  return [...value];
}

/**
 * Validate unknown input as a {@link WowManifest}. Returns a fresh,
 * JSON-safe copy. Unknown capabilities, duplicates, empty fields, and
 * non-string entries are rejected with {@link InvalidArgumentError}.
 */
export function parseManifest(value: unknown): WowManifest {
  if (!isRecord(value)) {
    throw new InvalidArgumentError("manifest must be an object");
  }
  const id = requireString(value, "id");
  const displayName = requireString(value, "displayName");
  const version = requireString(value, "version");
  const folderId = requireString(value, "folderId");
  const executables = requireStringArray(value, "executables");
  const flavors = requireStringArray(value, "flavors");
  const rawCapabilities = requireStringArray(value, "capabilities");
  const capabilities: WowCapability[] = [];
  for (const capability of rawCapabilities) {
    if (!(WOW_CAPABILITIES as readonly string[]).includes(capability)) {
      throw new InvalidArgumentError(`unknown capability in manifest: ${JSON.stringify(capability)}`);
    }
    capabilities.push(capability as WowCapability);
  }
  return { id, displayName, version, folderId, capabilities, executables, flavors };
}
