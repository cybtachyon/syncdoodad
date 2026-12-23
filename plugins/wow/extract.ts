/**
 * Game → staging extraction.
 *
 * For each discovered (and enabled) flavor, every SavedVariables
 * file found under `WTF/Account/.../SavedVariables/` is copied in
 * full bytes to `staging/<flavor>/<flavor-relative path>` with a
 * `<file>.meta.json` sidecar (monotonic `exportedAt`, `machineId`,
 * SHA-256, classification). When the owning add-on's `.toc` declares
 * `## SavedVariables` names, `extractKeys` is run for conflict
 * metadata only — the staged transport is always the full file, and
 * merging happens on inject.
 *
 * `WTF/Config.wtf` is staged per flavor when `includeConfigWtf` is
 * set. `Interface/AddOns` code, `Cache/`, and `Logs/` are never
 * collected (discovery never returns them). Files that do not parse
 * as SavedVariables or have no top-level assignments are skipped
 * safely. All reads/writes go through the jailed layer.
 */
import { basename, join } from "node:path";

import { extractKeys } from "../../src/lua/blob.js";
import { parseLua } from "../../src/lua/parser.js";
import {
  addonNameForSavedVariable,
  discoverInstalls,
  enumerateAddons,
  findSavedVariables,
  type DiscoveredAddon,
  type DiscoveryFs,
} from "./discover.js";
import { nodeDiscoveryFs, toRelative, type WowJail } from "./jailed-fs.js";
import { classifyFile, defaultMachineIgnorePaths, type Classification } from "./classify.js";
import {
  metaPathFor,
  monotonicExportedAt,
  parseStageMeta,
  sha256Hex,
  type StageMeta,
} from "./meta.js";
import { isAddonEnabled, type WowSettings } from "./settings.js";

export interface ExtractDeps {
  jail: WowJail;
  /** Absolute WoW install root containing flavor directories. */
  installRoot: string;
  discoveryFs?: DiscoveryFs;
  settings: WowSettings;
  machineId: string;
  /** Current time in ms; defaults to `Date.now`. Injectable for tests. */
  now?: () => number;
}

export interface StagedFileRecord {
  /** Path under the staging root, `/`-separated. */
  stagedRelativePath: string;
  /** Path relative to the flavor directory, `/`-separated. */
  sourceRelativePath: string;
  flavor: string;
  class: StageMeta["class"];
  addon?: string;
}

export interface ExtractReport {
  /** Flavors that were processed, in manifest order. */
  flavors: string[];
  /** Number of files staged (SavedVariables + Config.wtf). */
  staged: number;
  /** Number of candidate files skipped (unparseable / empty / filtered). */
  skipped: number;
  files: StagedFileRecord[];
}

function applyClassOverride(
  classification: Classification,
  addonName: string | undefined,
  settings: WowSettings,
): Classification {
  const override = addonName !== undefined ? settings.classOverrides[addonName] : undefined;
  if (override === undefined || override === classification.syncClass) return classification;
  return {
    syncClass: override,
    machineIgnorePaths:
      override === "B" ? defaultMachineIgnorePaths(addonName) : [],
  };
}

async function previousExportedAt(jail: WowJail, stagedRelative: string): Promise<string | undefined> {
  try {
    const raw = await jail.readFile("staging", metaPathFor(stagedRelative));
    return parseStageMeta(raw.toString("utf8")).exportedAt;
  } catch {
    return undefined;
  }
}

async function stageFile(
  deps: ExtractDeps,
  options: {
    flavor: string;
    sourceRelativePath: string;
    bytes: Buffer;
    classification: Classification;
    addon?: string;
    topLevelVars: string[];
  },
): Promise<StagedFileRecord> {
  const now = deps.now ?? Date.now;
  const stagedRelativePath = `${options.flavor}/${options.sourceRelativePath}`;
  const exportedAt = monotonicExportedAt(
    now(),
    await previousExportedAt(deps.jail, stagedRelativePath),
  );
  const meta: StageMeta = {
    exportedAt,
    machineId: deps.machineId,
    pluginId: "wow",
    flavor: options.flavor,
    sourceRelativePath: options.sourceRelativePath,
    sha256: sha256Hex(options.bytes),
    class: options.classification.syncClass,
    topLevelVars: options.topLevelVars,
    machineIgnorePaths: options.classification.machineIgnorePaths,
  };
  if (options.addon !== undefined) meta.addon = options.addon;
  await deps.jail.writeAtomic("staging", stagedRelativePath, options.bytes);
  await deps.jail.writeJsonAtomic("staging", metaPathFor(stagedRelativePath), meta);
  return {
    stagedRelativePath,
    sourceRelativePath: options.sourceRelativePath,
    flavor: options.flavor,
    class: meta.class,
    ...(options.addon !== undefined ? { addon: options.addon } : {}),
  };
}

/** Extract one flavor's SavedVariables + Config.wtf into staging. */
async function extractFlavor(
  deps: ExtractDeps,
  flavor: string,
  flavorDir: string,
): Promise<{ records: StagedFileRecord[]; skipped: number }> {
  const discovery = deps.discoveryFs ?? nodeDiscoveryFs;
  const records: StagedFileRecord[] = [];
  let skipped = 0;
  const addons = await enumerateAddons(flavorDir, discovery);
  const addonByName = new Map(addons.map((addon) => [addon.dirName, addon]));
  const files = await findSavedVariables(join(flavorDir, "WTF"), discovery);

  for (const filePath of files) {
    const sourceRelativePath = toRelative(flavorDir, filePath);
    const addonName = addonNameForSavedVariable(filePath, addons);
    if (!isAddonEnabled(deps.settings, addonName)) {
      skipped++;
      continue;
    }
    const addon: DiscoveredAddon | undefined =
      addonName !== undefined ? addonByName.get(addonName) : undefined;
    let bytes: Buffer;
    try {
      bytes = await deps.jail.readFile("wow", toRelative(deps.installRoot, filePath));
    } catch {
      skipped++;
      continue;
    }
    let parsed;
    try {
      parsed = parseLua(bytes.toString("utf8"));
    } catch {
      // Not a SavedVariables file (or corrupted): skip safely.
      skipped++;
      continue;
    }
    if (parsed.variables.length === 0) {
      skipped++;
      continue;
    }
    const topLevelVars = parsed.variables.map((variable) => variable.name);
    let presentVars = topLevelVars;
    const tocVars = [
      ...(addon?.savedVariables ?? []),
      ...(addon?.savedVariablesPerCharacter ?? []),
    ];
    if (tocVars.length > 0) {
      try {
        const blob = extractKeys(bytes.toString("utf8"), tocVars, {
          machineId: deps.machineId,
        });
        presentVars = Object.keys(blob.variables);
        if (presentVars.length === 0) {
          skipped++;
          continue;
        }
      } catch {
        skipped++;
        continue;
      }
    }
    const classification = applyClassOverride(
      classifyFile({
        addonName,
        addon,
        fileName: basename(filePath),
        topLevelVars,
        extraIgnorePaths: addonName !== undefined ? deps.settings.machineIgnorePaths[addonName] : undefined,
      }),
      addonName,
      deps.settings,
    );
    records.push(
      await stageFile(deps, {
        flavor,
        sourceRelativePath,
        bytes,
        classification,
        ...(addonName !== undefined ? { addon: addonName } : {}),
        topLevelVars: presentVars,
      }),
    );
  }

  if (deps.settings.includeConfigWtf) {
    const configRelative = "WTF/Config.wtf";
    try {
      const bytes = await deps.jail.readFile("wow", `${flavor}/${configRelative}`);
      records.push(
        await stageFile(deps, {
          flavor,
          sourceRelativePath: configRelative,
          bytes,
          classification: { syncClass: "B", machineIgnorePaths: ["gx*"] },
          topLevelVars: [],
        }),
      );
    } catch {
      // No Config.wtf for this flavor: nothing to stage.
    }
  }
  return { records, skipped };
}

/** Run a full extract: game → staging for every enabled flavor. */
export async function extractWow(deps: ExtractDeps): Promise<ExtractReport> {
  const discovery = deps.discoveryFs ?? nodeDiscoveryFs;
  const installs = await discoverInstalls(deps.installRoot, discovery);
  const report: ExtractReport = { flavors: [], staged: 0, skipped: 0, files: [] };
  for (const install of installs) {
    if (
      deps.settings.enabledFlavors !== "all" &&
      !deps.settings.enabledFlavors.includes(install.flavor)
    ) {
      continue;
    }
    report.flavors.push(install.flavor);
    const result = await extractFlavor(deps, install.flavor, install.flavorDir);
    report.files.push(...result.records);
    report.staged += result.records.length;
    report.skipped += result.skipped;
  }
  return report;
}
