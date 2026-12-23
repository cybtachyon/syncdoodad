import assert from "node:assert/strict";
import { mkdir, readFile, readdir, rm, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, it } from "node:test";

import { InvalidArgumentError } from "../src/core/errors.js";
import { classifyFile, defaultMachineIgnorePaths } from "../plugins/wow/classify.js";
import {
  addonNameForSavedVariable,
  discoverInstalls,
  enumerateAddons,
  findSavedVariables,
  parseToc,
} from "../plugins/wow/discover.js";
import { WowPlugin } from "../plugins/wow/plugin.js";
import { WOW_MANIFEST, parseManifest } from "../plugins/wow/manifest.js";
import { validateSettings } from "../plugins/wow/settings.js";
import {
  AUCTIONATOR_LUA,
  AUCTIONATOR_LUA_OLD,
  CONFIG_WTF_LOCAL,
  ELVUI_LUA_LOCAL,
  makeWowTree,
  tempDir,
} from "./helpers/wow-fixture.js";

const T0 = Date.parse("2025-12-01T00:00:00.000Z");
const T1 = Date.parse("2026-01-01T00:00:00.000Z");
const T2 = Date.parse("2026-01-02T00:00:00.000Z");

async function setMtime(path: string, when: number): Promise<void> {
  const date = new Date(when);
  await utimes(path, date, date);
}

/** Point every file under `root` at mtime `when` (deterministic staleness). */
async function setTreeMtime(root: string, when: number): Promise<void> {
  const entries = await readdir(root, { recursive: true, withFileTypes: true });
  for (const entry of entries) {
    if (entry.isFile()) {
      const full = join(entry.parentPath ?? root, entry.name);
      await setMtime(full, when);
    }
  }
}

describe("wow manifest", () => {
  it("declares exactly the three nshm capabilities", () => {
    assert.deepEqual(WOW_MANIFEST.capabilities, ["nshm:saves", "nshm:lua", "nshm:machine"]);
    assert.equal(WOW_MANIFEST.id, "wow");
    assert.equal(WOW_MANIFEST.folderId, "wow");
    assert.ok(WOW_MANIFEST.executables.includes("Wow.exe"));
    assert.ok(WOW_MANIFEST.executables.includes("proton"));
    assert.ok(WOW_MANIFEST.flavors.includes("_retail_"));
    assert.ok(WOW_MANIFEST.flavors.includes("_classic_era_"));
  });

  it("survives a JSON round-trip through parseManifest", () => {
    assert.deepEqual(parseManifest(JSON.parse(JSON.stringify(WOW_MANIFEST))), WOW_MANIFEST);
  });

  it("rejects unknown capabilities", () => {
    assert.throws(
      () => parseManifest({ ...WOW_MANIFEST, capabilities: ["nshm:saves", "nshm:network"] }),
      InvalidArgumentError,
    );
  });

  it("rejects duplicate flavors and empty fields", () => {
    assert.throws(
      () => parseManifest({ ...WOW_MANIFEST, flavors: ["_retail_", "_retail_"] }),
      InvalidArgumentError,
    );
    assert.throws(() => parseManifest({ ...WOW_MANIFEST, id: "" }), InvalidArgumentError);
    assert.throws(() => parseManifest("nope"), InvalidArgumentError);
  });
});

describe("wow discovery", () => {
  it("discovers flavors with a WTF subdir only", async () => {
    const root = await tempDir("wow-discover-");
    await makeWowTree(root);
    await mkdir(join(root, "_ptr_"), { recursive: true }); // no WTF
    const installs = await discoverInstalls(root);
    assert.deepEqual(
      installs.map((install) => install.flavor),
      ["_retail_", "_classic_"],
    );
    assert.ok(installs[0]!.wtfDir.endsWith(join("_retail_", "WTF")));
  });

  it("enumerates add-ons from .toc files, deriving SavedVariables", async () => {
    const root = await tempDir("wow-enum-");
    await makeWowTree(root);
    const addons = await enumerateAddons(join(root, "_retail_"));
    const names = addons.map((addon) => addon.dirName);
    assert.ok(names.includes("Auctionator"));
    assert.ok(names.includes("ElvUI"));
    assert.ok(!names.includes("NoToc"));
    const elvui = addons.find((addon) => addon.dirName === "ElvUI")!;
    assert.deepEqual(elvui.savedVariables, ["ElvDB", "ElvDBMover", "ElvUIConfig"]);
    assert.equal(elvui.title, "ElvUI");
    assert.equal(elvui.interfaceVersion, "110200");
    const custom = addons.find((addon) => addon.dirName === "CustomAddon")!;
    assert.equal(custom.syncClass, "A");
  });

  it("parses .toc SavedVariablesPerCharacter and X-Category", () => {
    const parsed = parseToc(
      "## Title: X\n## SavedVariables: FooDB\n## SavedVariablesPerCharacter: FooDBChar\n## X-Category: Test\n## X-SyncDoodad-Class: B\n",
      "Fallback",
    );
    assert.deepEqual(parsed.savedVariables, ["FooDB"]);
    assert.deepEqual(parsed.savedVariablesPerCharacter, ["FooDBChar"]);
    assert.equal(parsed.category, "Test");
    assert.equal(parsed.syncClass, "B");
    assert.equal(parseToc("## Interface: 1\n", "Fallback").title, "Fallback");
  });

  it("finds account-wide and per-character SavedVariables, excluding decoys", async () => {
    const root = await tempDir("wow-sv-");
    await makeWowTree(root);
    const files = await findSavedVariables(join(root, "_retail_", "WTF"));
    const names = files.map((file) => file.split(/[\\/]/).pop());
    assert.ok(names.includes("Auctionator.lua"));
    assert.ok(names.includes("ElvUI-Player1-Realm1.lua"));
    assert.ok(!names.includes("evil.lua"));
    assert.ok(!names.includes("session.lua"));
    assert.ok(files.every((file) => !file.includes("Interface")));
  });

  it("maps per-character files to their add-on", async () => {
    const root = await tempDir("wow-map-");
    await makeWowTree(root);
    const addons = await enumerateAddons(join(root, "_retail_"));
    assert.equal(
      addonNameForSavedVariable(join(root, "_retail_", "WTF", "Account", "MAIN", "SavedVariables", "Auctionator.lua"), addons),
      "Auctionator",
    );
    assert.equal(
      addonNameForSavedVariable(join(root, "ElvUI-Player1-Realm1.lua"), addons),
      "ElvUI",
    );
    assert.equal(addonNameForSavedVariable(join(root, "Unknown.lua"), addons), undefined);
  });
});

describe("wow classification", () => {
  it("classifies Auctionator / TSM as Class A", () => {
    assert.equal(classifyFile({ addonName: "Auctionator", fileName: "Auctionator.lua", topLevelVars: ["AuctionatorDB"] }).syncClass, "A");
    assert.equal(classifyFile({ addonName: "TSM", fileName: "TSM.lua", topLevelVars: ["TSMDB"] }).syncClass, "A");
    // A *DB variable alone never makes a file Class A.
    assert.equal(classifyFile({ addonName: "SomeAddon", fileName: "SomeAddon.lua", topLevelVars: ["SomeDB"] }).syncClass, "file");
  });

  it("classifies ElvUI / Bartender4 / VuhDo as Class B with ignore paths", () => {
    const elvui = classifyFile({ addonName: "ElvUI", fileName: "ElvUI.lua", topLevelVars: ["ElvDB"] });
    assert.equal(elvui.syncClass, "B");
    assert.ok(elvui.machineIgnorePaths.includes("ElvDB.profiles.*.movers"));
    assert.ok(defaultMachineIgnorePaths("Bartender4").includes("BT4DB.*.anchors"));
    assert.ok(defaultMachineIgnorePaths("VuhDo").includes("VuhDoDB.*.anchors"));
    assert.equal(classifyFile({ addonName: "VuhDo", fileName: "VuhDo.lua", topLevelVars: ["VuhDoDB"] }).syncClass, "B");
  });

  it("honours .toc opt-ins over the explicit lists", () => {
    assert.equal(
      classifyFile({
        addon: { dirName: "CustomAddon", title: "Custom", savedVariables: [], savedVariablesPerCharacter: [], syncClass: "A", tocPath: "x" },
        fileName: "CustomAddon.lua",
        topLevelVars: ["CustomDB"],
      }).syncClass,
      "A",
    );
  });

  it("classifies Config.wtf as Class B with gx* ignore", () => {
    const config = classifyFile({ fileName: "Config.wtf", topLevelVars: [] });
    assert.equal(config.syncClass, "B");
    assert.deepEqual(config.machineIgnorePaths, ["gx*"]);
  });
});

describe("wow settings", () => {
  it("returns sane defaults", () => {
    const settings = validateSettings(undefined);
    assert.equal(settings.enabledFlavors, "all");
    assert.equal(settings.includeConfigWtf, true);
    assert.equal(settings.debounceMs, 3000);
  });

  it("rejects unknown flavors and bad class overrides", () => {
    assert.throws(() => validateSettings({ enabledFlavors: ["_nope_"] }), InvalidArgumentError);
    assert.throws(() => validateSettings({ classOverrides: { Auctionator: "C" } }), InvalidArgumentError);
    assert.throws(() => validateSettings({ debounceMs: -1 }), InvalidArgumentError);
  });
});

describe("wow extract", () => {
  it("stages SavedVariables + Config.wtf with metas, skipping broken files", async () => {
    const root = await tempDir("wow-extract-");
    await makeWowTree(root);
    const staging = await tempDir("wow-staging-");
    const appData = await tempDir("wow-appdata-");
    const plugin = new WowPlugin({
      roots: { wowRoot: root, stagingRoot: staging, appDataRoot: appData },
      machineId: "machine-1",
      now: () => T1,
    });
    await plugin.extract();
    const report = plugin.lastExtractReport!;
    assert.deepEqual(report.flavors, ["_retail_", "_classic_"]);
    assert.ok(report.staged >= 12, `staged=${report.staged}`);
    assert.ok(report.skipped >= 2, `skipped=${report.skipped}`); // Broken.lua + Empty.lua
    const auctionator = report.files.find(
      (file) => file.stagedRelativePath.endsWith("Auctionator.lua"),
    )!;
    assert.equal(auctionator.class, "A");
    assert.equal(auctionator.addon, "Auctionator");
    const meta = JSON.parse(
      await readFile(join(staging, ...auctionator.stagedRelativePath.split("/")) + ".meta.json", "utf8"),
    );
    assert.equal(meta.exportedAt, new Date(T1).toISOString());
    assert.equal(meta.machineId, "machine-1");
    assert.equal(meta.pluginId, "wow");
    assert.equal(meta.sha256.length, 64);
    assert.deepEqual(meta.topLevelVars, ["AuctionatorDB"]);
    const staged = await readFile(join(staging, ...auctionator.stagedRelativePath.split("/")), "utf8");
    assert.equal(staged, AUCTIONATOR_LUA);
    // No add-on code or decoys staged.
    const stagedNames = await readdir(staging, { recursive: true });
    assert.ok(stagedNames.every((name) => !String(name).includes("Interface") && !String(name).includes("evil.lua")));
    const config = report.files.find((file) => file.stagedRelativePath.endsWith("Config.wtf"))!;
    assert.equal(config.class, "B");
  });

  it("keeps exportedAt monotonic across re-extracts", async () => {
    const root = await tempDir("wow-mono-");
    await makeWowTree(root);
    const staging = await tempDir("wow-staging-");
    const appData = await tempDir("wow-appdata-");
    const plugin = new WowPlugin({
      roots: { wowRoot: root, stagingRoot: staging, appDataRoot: appData },
      machineId: "machine-1",
      now: () => T1,
    });
    await plugin.extract();
    const first = plugin.lastExtractReport!.files.find((f) => f.stagedRelativePath.endsWith("Auctionator.lua"))!;
    const firstMeta = JSON.parse(await readFile(join(staging, ...first.stagedRelativePath.split("/")) + ".meta.json", "utf8"));
    await plugin.extract(); // same clock
    const second = plugin.lastExtractReport!.files.find((f) => f.stagedRelativePath.endsWith("Auctionator.lua"))!;
    const secondMeta = JSON.parse(await readFile(join(staging, ...second.stagedRelativePath.split("/")) + ".meta.json", "utf8"));
    assert.equal(Date.parse(secondMeta.exportedAt), Date.parse(firstMeta.exportedAt) + 1);
  });

  it("honours includeConfigWtf=false and enabledFlavors", async () => {
    const root = await tempDir("wow-filter-");
    await makeWowTree(root);
    const staging = await tempDir("wow-staging-");
    const appData = await tempDir("wow-appdata-");
    const plugin = new WowPlugin({
      roots: { wowRoot: root, stagingRoot: staging, appDataRoot: appData },
      machineId: "machine-1",
      now: () => T1,
      settings: { includeConfigWtf: false, enabledFlavors: ["_classic_"] },
    });
    await plugin.extract();
    assert.deepEqual(plugin.lastExtractReport!.flavors, ["_classic_"]);
    assert.ok(plugin.lastExtractReport!.files.every((file) => !file.stagedRelativePath.endsWith("Config.wtf")));
  });
});

describe("wow inject round-trip", () => {
  async function twoDevices() {
    const root1 = await tempDir("wow-dev1-");
    await makeWowTree(root1);
    const root2 = await tempDir("wow-dev2-");
    await makeWowTree(root2, {
      flavors: ["_retail_"],
      overrides: {
        "_retail_/WTF/Account/MAIN/SavedVariables/ElvUI.lua": ELVUI_LUA_LOCAL,
        "_retail_/WTF/Account/MAIN/SavedVariables/Auctionator.lua": AUCTIONATOR_LUA_OLD,
        "_retail_/WTF/Config.wtf": CONFIG_WTF_LOCAL,
      },
    });
    await setTreeMtime(root2, T0);
    const staging = await tempDir("wow-shared-staging-");
    const appData1 = await tempDir("wow-app1-");
    const appData2 = await tempDir("wow-app2-");
    const device1 = new WowPlugin({
      roots: { wowRoot: root1, stagingRoot: staging, appDataRoot: appData1 },
      machineId: "machine-1",
      now: () => T1,
    });
    const device2 = new WowPlugin({
      roots: { wowRoot: root2, stagingRoot: staging, appDataRoot: appData2 },
      machineId: "machine-2",
      now: () => T1,
    });
    return { root1, root2, staging, appData1, appData2, device1, device2 };
  }

  it("replaces Class A wholesale, merges Class B preserving local movers, merges Config.wtf gx*", async () => {
    const { root2, device1, device2 } = await twoDevices();
    await device1.extract();
    // Syncthing conflict artifact planted on device 2.
    const svDir = join(root2, "_retail_", "WTF", "Account", "MAIN", "SavedVariables");
    await writeFile(join(svDir, "Auctionator.lua.sync-conflict-20260101-abc123"), AUCTIONATOR_LUA_OLD);
    await device2.inject();
    const report = device2.lastInjectReport!;
    assert.ok(report.applied > 0, JSON.stringify(report));
    assert.equal(report.staleDropped, 0);
    assert.equal(report.conflictsRemoved, 1);
    assert.equal(
      await readFile(join(svDir, "Auctionator.lua"), "utf8"),
      AUCTIONATOR_LUA,
    );
    await assert.rejects(() => readFile(join(svDir, "Auctionator.lua.sync-conflict-20260101-abc123"), "utf8"));
    const elvui = await readFile(join(svDir, "ElvUI.lua"), "utf8");
    // Local machine values preserved.
    assert.ok(elvui.includes("x = 777"), elvui);
    assert.ok(elvui.includes("uiScale = 1.5"), elvui);
    assert.ok(elvui.includes('theme = "dark"'), elvui); // non-ignored key updated
    assert.ok(report.preservedPaths.some((path) => path.includes("movers")), JSON.stringify(report.preservedPaths));
    const config = await readFile(join(root2, "_retail_", "WTF", "Config.wtf"), "utf8");
    assert.ok(config.includes('SET gxResolution "2560x1440"'), config); // local gx* wins
    assert.ok(config.includes('SET realmListIndex "1"'), config); // incoming wins elsewhere
  });

  it("stores machine overrides outside staging and reapplies them when the local file vanishes", async () => {
    const { root2, staging, device1, device2 } = await twoDevices();
    await device1.extract();
    await device2.inject();
    const stagingEntries = await readdir(staging, { recursive: true });
    assert.ok(
      stagingEntries.every((name) => !String(name).includes("machine-overrides")),
      String(stagingEntries),
    );
    // Verify behaviourally: delete the local file and inject a newer
    // export — movers must be restored from the overrides file.
    const elvuiPath = join(root2, "_retail_", "WTF", "Account", "MAIN", "SavedVariables", "ElvUI.lua");
    await rm(elvuiPath);
    // Bump the staged meta forward so the copy path runs.
    const stagedElvui = join(
      staging,
      "_retail_",
      "WTF",
      "Account",
      "MAIN",
      "SavedVariables",
      "ElvUI.lua",
    );
    const metaPath = `${stagedElvui}.meta.json`;
    const meta = JSON.parse(await readFile(metaPath, "utf8"));
    meta.exportedAt = new Date(T2).toISOString();
    await writeFile(metaPath, JSON.stringify(meta, null, 2));
    await device2.inject();
    const restored = await readFile(elvuiPath, "utf8");
    assert.ok(restored.includes("x = 777"), restored);
    assert.ok(restored.includes("uiScale = 1.5"), restored);
  });

  it("drops older incoming exports silently", async () => {
    const { root2, staging, device1, device2 } = await twoDevices();
    await device1.extract();
    await device2.inject();
    // Age the staged Auctionator export and change its content.
    const staged = join(staging, "_retail_", "WTF", "Account", "MAIN", "SavedVariables", "Auctionator.lua");
    await writeFile(staged, AUCTIONATOR_LUA_OLD);
    const meta = JSON.parse(await readFile(`${staged}.meta.json`, "utf8"));
    meta.exportedAt = new Date(T0).toISOString();
    await writeFile(`${staged}.meta.json`, JSON.stringify(meta, null, 2));
    const before = await readFile(join(root2, "_retail_", "WTF", "Account", "MAIN", "SavedVariables", "Auctionator.lua"), "utf8");
    await device2.inject();
    assert.ok(device2.lastInjectReport!.staleDropped >= 1, JSON.stringify(device2.lastInjectReport));
    assert.equal(
      await readFile(join(root2, "_retail_", "WTF", "Account", "MAIN", "SavedVariables", "Auctionator.lua"), "utf8"),
      before,
    );
  });

  it("skips flavors missing on the target and copies when the local add-on file is absent", async () => {
    const { root2, device1, device2 } = await twoDevices();
    // Device 2 has only _retail_ (fixture), so _classic_ metas are skipped.
    // Also remove the local VuhDo file: inject must copy incoming.
    const vuhdo = join(root2, "_retail_", "WTF", "Account", "MAIN", "SavedVariables", "VuhDo.lua");
    await rm(vuhdo);
    await device1.extract();
    await device2.inject();
    const report = device2.lastInjectReport!;
    assert.ok(report.missingTargets.length > 0, JSON.stringify(report));
    assert.ok(report.missingTargets.some((target) => target.includes("Auctionator.lua")));
    assert.ok((await readFile(vuhdo, "utf8")).includes("VuhDoDB"));
  });

  it("getInjectTargets lists local game files for staged metas", async () => {
    const { root2, device1, device2 } = await twoDevices();
    await device1.extract();
    const targets = await device2.getInjectTargets();
    assert.ok(targets.length > 0);
    assert.ok(targets.some((target) => target.includes("_retail_") && target.endsWith("Auctionator.lua")));
    assert.ok(targets.every((target) => target.startsWith(root2)));
    assert.ok(targets.every((target) => !target.includes("_classic_")));
  });

  it("detect lists installed flavors", async () => {
    const { device1 } = await twoDevices();
    assert.deepEqual(
      (await device1.detect()).map((install) => install.flavor),
      ["_retail_", "_classic_"],
    );
  });
});

describe("wow plugin jail boundary", () => {
  it("no plugin file except jailed-fs.ts imports raw node:fs or child_process", async () => {
    const pluginDir = new URL("../plugins/wow/", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");
    const entries = await readdir(pluginDir);
    const offenders: string[] = [];
    for (const entry of entries) {
      if (!entry.endsWith(".ts")) continue;
      const text = await readFile(join(pluginDir, entry), "utf8");
      if ((text.includes('from "node:fs') || text.includes('from "node:child_process"')) && entry !== "jailed-fs.ts") {
        offenders.push(entry);
      }
    }
    assert.deepEqual(offenders, []);
  });
});
