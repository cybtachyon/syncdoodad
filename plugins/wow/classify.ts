/**
 * Class A / Class B / plain-file classification for SavedVariables.
 *
 * - **Class A** — latest-wins databases (Auctionator, TradeSkillMaster
 *   / TSM). WoW rewrites these in full on `/reload` or logout, so
 *   inject replaces wholesale and drops stale exports.
 * - **Class B** — machine-specific UI/layout (ElvUI, Bartender4,
 *   VuhDo, `Config.wtf`). Inject merges with `patchKeys` so local
 *   values win for `machineIgnorePaths`.
 * - Everything else is plain file sync with latest-wins on
 *   `exportedAt` + sidecar meta (documented fallback).
 *
 * Classification is explicit only: an add-on name on the explicit
 * lists, or a `## X-SyncDoodad-Class: A|B` opt-in in its `.toc`.
 * No size or content heuristics. Precedence: `.toc` opt-in wins
 * over the explicit lists (the add-on author declared it), and a
 * settings-level class override (applied by `extract`) wins over both.
 */
import type { DiscoveredAddon, SyncClass } from "./discover.js";

export type { SyncClass };

/** Explicit Class A add-ons (by `Interface/AddOns` directory name). */
export const CLASS_A_ADDONS: readonly string[] = ["Auctionator", "TradeSkillMaster", "TSM"];

/** Explicit Class B add-ons (by `Interface/AddOns` directory name). */
export const CLASS_B_ADDONS: readonly string[] = ["ElvUI", "Bartender4", "VuhDo"];

export interface Classification {
  syncClass: SyncClass;
  /**
   * Dot paths (from the top-level variable, `*` = one segment) whose
   * local values win on inject for Class B files. Empty for Class A
   * and plain files.
   */
  machineIgnorePaths: string[];
}

const EMPTY: Classification = { syncClass: "file", machineIgnorePaths: [] };

/** Default `machineIgnorePaths` for the explicit Class B add-ons. */
export function defaultMachineIgnorePaths(addonName: string | undefined): string[] {
  switch (addonName) {
    case "ElvUI":
      return [
        "ElvDB.profiles.*.movers",
        "ElvDB.profiles.*.anchors",
        "ElvDB.profiles.*.resolution",
        "ElvDB.profiles.*.uiScale",
        "ElvDBMover.*",
        "ElvDBMover",
        "ElvUIConfig.uiScale",
      ];
    case "Bartender4":
      return ["BT4DB.*.anchors", "BT4DB.*.movers", "BT4DB.*.position"];
    case "VuhDo":
      return ["VuhDoDB.*.anchors", "VuhDoDB.*.movers", "VuhDoDB.*.position"];
    default:
      return [];
  }
}

function isClassAAddon(addonName: string): boolean {
  return CLASS_A_ADDONS.includes(addonName);
}

function isClassBAddon(addonName: string): boolean {
  return CLASS_B_ADDONS.includes(addonName);
}

/** Classify a discovered add-on (from its `.toc` opt-in, else the explicit lists). */
export function classifyAddon(addon: DiscoveredAddon): Classification {
  if (addon.syncClass !== undefined) {
    return {
      syncClass: addon.syncClass,
      machineIgnorePaths:
        addon.syncClass === "B" ? defaultMachineIgnorePaths(addon.dirName) : [],
    };
  }
  if (isClassAAddon(addon.dirName)) return { syncClass: "A", machineIgnorePaths: [] };
  if (isClassBAddon(addon.dirName)) {
    return { syncClass: "B", machineIgnorePaths: defaultMachineIgnorePaths(addon.dirName) };
  }
  return { ...EMPTY };
}

export interface ClassifyFileInput {
  /** Owning add-on directory name, when known. */
  addonName?: string;
  /** Owning add-on's `.toc` metadata, when known. */
  addon?: DiscoveredAddon;
  /** SavedVariables file basename, e.g. `Auctionator.lua`. */
  fileName: string;
  /** Top-level variable names present in the file (from `parseLua`). */
  topLevelVars: readonly string[];
  /** Extra ignore paths supplied via settings for this add-on. */
  extraIgnorePaths?: readonly string[];
}

/**
 * Classify one SavedVariables file. The explicit list is matched on
 * add-on name; a `*DB`-suffixed top-level variable alone never makes
 * a file Class A (no heuristics) — it only confirms the explicit
 * add-on match. `Config.wtf` is always Class B (handled specially
 * by inject via the `gx*` rules).
 */
export function classifyFile(input: ClassifyFileInput): Classification {
  if (input.fileName === "Config.wtf") {
    return { syncClass: "B", machineIgnorePaths: ["gx*"] };
  }
  const addon = input.addon;
  const addonName = input.addonName ?? addon?.dirName;
  if (addon?.syncClass !== undefined) {
    return {
      syncClass: addon.syncClass,
      machineIgnorePaths: mergeIgnorePaths(
        addon.syncClass === "B" ? defaultMachineIgnorePaths(addonName) : [],
        input.extraIgnorePaths,
      ),
    };
  }
  if (addonName !== undefined && isClassAAddon(addonName)) {
    // Explicit add-on match; a `*DB` top-level variable confirms it.
    // The add-on name alone is sufficient — files from these add-ons
    // are full-rewrite databases by definition.
    return { syncClass: "A", machineIgnorePaths: [] };
  }
  if (addonName !== undefined && isClassBAddon(addonName)) {
    return {
      syncClass: "B",
      machineIgnorePaths: mergeIgnorePaths(
        defaultMachineIgnorePaths(addonName),
        input.extraIgnorePaths,
      ),
    };
  }
  // Plain file sync (latest-wins on exportedAt + meta fallback).
  return { ...EMPTY };
}

function mergeIgnorePaths(
  base: readonly string[],
  extra: readonly string[] | undefined,
): string[] {
  const merged = [...base];
  for (const path of extra ?? []) {
    if (!merged.includes(path)) merged.push(path);
  }
  return merged;
}

/** Whether `fileName` is the per-flavor `Config.wtf`. */
export function isConfigWtf(fileName: string): boolean {
  return fileName === "Config.wtf";
}
