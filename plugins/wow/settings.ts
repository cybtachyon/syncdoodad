/**
 * WoW plugin settings: pure model + validation (UI lives in TASK-010).
 *
 * Settings are plain data; `validateSettings` normalizes unknown
 * input (e.g. parsed JSON from `nshm:config`) into a {@link WowSettings}
 * or throws {@link InvalidArgumentError}. Defaults sync every
 * discovered flavor, include `Config.wtf`, and use the engine's
 * 3-second exit debounce.
 */
import { EXIT_DEBOUNCE_MS } from "../../src/core/time.js";
import { InvalidArgumentError } from "../../src/core/errors.js";
import type { SyncClass } from "./discover.js";
import { WOW_FLAVORS } from "./manifest.js";

export interface WowSettings {
  /** `"all"` syncs every discovered flavor; otherwise an explicit list. */
  enabledFlavors: "all" | string[];
  /** Stage and inject each flavor's `WTF/Config.wtf`. */
  includeConfigWtf: boolean;
  /** Exit debounce passed to the watchdog (ms). */
  debounceMs: number;
  /** Add-on directory names never synced. */
  excludedAddons: string[];
  /** When non-empty, only these add-on directory names are synced. */
  includedAddons: string[];
  /** Per-add-on class override, keyed by add-on directory name. */
  classOverrides: Record<string, SyncClass>;
  /** Extra `machineIgnorePaths` per add-on, merged over defaults. */
  machineIgnorePaths: Record<string, string[]>;
}

export const DEFAULT_WOW_SETTINGS: WowSettings = {
  enabledFlavors: "all",
  includeConfigWtf: true,
  debounceMs: EXIT_DEBOUNCE_MS,
  excludedAddons: [],
  includedAddons: [],
  classOverrides: {},
  machineIgnorePaths: {},
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function optionalStringArray(input: Record<string, unknown>, field: string): string[] | undefined {
  const value = input[field];
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.some((entry) => typeof entry !== "string")) {
    throw new InvalidArgumentError(`settings.${field} must be an array of strings`);
  }
  return [...value];
}

function validateEnabledFlavors(value: unknown): "all" | string[] {
  if (value === undefined || value === "all") return "all";
  if (!Array.isArray(value)) {
    throw new InvalidArgumentError('settings.enabledFlavors must be "all" or an array of flavors');
  }
  for (const flavor of value) {
    if (typeof flavor !== "string" || !WOW_FLAVORS.includes(flavor)) {
      throw new InvalidArgumentError(`settings.enabledFlavors contains unknown flavor ${JSON.stringify(flavor)}`);
    }
  }
  return [...new Set(value)];
}

function validateClassOverrides(value: unknown): Record<string, SyncClass> {
  if (value === undefined) return {};
  if (!isRecord(value)) {
    throw new InvalidArgumentError("settings.classOverrides must be an object");
  }
  const result: Record<string, SyncClass> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (entry !== "A" && entry !== "B" && entry !== "file") {
      throw new InvalidArgumentError(
        `settings.classOverrides[${JSON.stringify(key)}] must be "A", "B", or "file"`,
      );
    }
    result[key] = entry;
  }
  return result;
}

function validateIgnorePaths(value: unknown): Record<string, string[]> {
  if (value === undefined) return {};
  if (!isRecord(value)) {
    throw new InvalidArgumentError("settings.machineIgnorePaths must be an object");
  }
  const result: Record<string, string[]> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (!Array.isArray(entry) || entry.some((path) => typeof path !== "string" || path === "")) {
      throw new InvalidArgumentError(
        `settings.machineIgnorePaths[${JSON.stringify(key)}] must be an array of non-empty strings`,
      );
    }
    result[key] = [...entry];
  }
  return result;
}

/**
 * Validate and normalize `input` into a {@link WowSettings}.
 * Missing fields fall back to {@link DEFAULT_WOW_SETTINGS}; unknown
 * fields are ignored. Throws {@link InvalidArgumentError} on bad types,
 * unknown flavors, or invalid class overrides.
 */
export function validateSettings(input: unknown): WowSettings {
  if (input === undefined || input === null) return structuredClone(DEFAULT_WOW_SETTINGS);
  if (!isRecord(input)) {
    throw new InvalidArgumentError("settings must be an object");
  }
  let debounceMs = DEFAULT_WOW_SETTINGS.debounceMs;
  if (input["debounceMs"] !== undefined) {
    if (
      typeof input["debounceMs"] !== "number" ||
      !Number.isInteger(input["debounceMs"]) ||
      input["debounceMs"] < 0
    ) {
      throw new InvalidArgumentError("settings.debounceMs must be a non-negative integer");
    }
    debounceMs = input["debounceMs"];
  }
  let includeConfigWtf = DEFAULT_WOW_SETTINGS.includeConfigWtf;
  if (input["includeConfigWtf"] !== undefined) {
    if (typeof input["includeConfigWtf"] !== "boolean") {
      throw new InvalidArgumentError("settings.includeConfigWtf must be a boolean");
    }
    includeConfigWtf = input["includeConfigWtf"];
  }
  return {
    enabledFlavors: validateEnabledFlavors(input["enabledFlavors"]),
    includeConfigWtf,
    debounceMs,
    excludedAddons: optionalStringArray(input, "excludedAddons") ?? [],
    includedAddons: optionalStringArray(input, "includedAddons") ?? [],
    classOverrides: validateClassOverrides(input["classOverrides"]),
    machineIgnorePaths: validateIgnorePaths(input["machineIgnorePaths"]),
  };
}

/** Whether `addonName` passes the include/exclude filters. */
export function isAddonEnabled(settings: WowSettings, addonName: string | undefined): boolean {
  if (addonName === undefined) return true; // unowned files are not add-on filtered
  if (settings.excludedAddons.includes(addonName)) return false;
  if (settings.includedAddons.length > 0 && !settings.includedAddons.includes(addonName)) {
    return false;
  }
  return true;
}
