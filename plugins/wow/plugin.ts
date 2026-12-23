/**
 * The World of Warcraft plugin, implementing the engine's
 * {@link SyncPlugin} contract (`detect` / `extract` / `inject` /
 * `getInjectTargets`).
 *
 * The plugin itself is pure orchestration: discovery, staging, and
 * injection live in `discover.ts` / `extract.ts` / `inject.ts`, and
 * all filesystem access goes through the jailed layer. The
 * supervisor (TASK-007) calls `extract()` after the exit debounce
 * and `inject()` under the per-plugin mutex only while the game is
 * stopped, snapshotting `getInjectTargets()` first.
 */
import { getMachineContext } from "../../src/core/machine.js";
import type { SyncPlugin } from "../../src/engine/plugin.js";
import {
  discoverInstalls,
  type DiscoveredInstall,
  type DiscoveryFs,
} from "./discover.js";
import { extractWow, type ExtractReport } from "./extract.js";
import { WowJail, nodeDiscoveryFs, type WowRoots } from "./jailed-fs.js";
import { injectWow, type InjectReport } from "./inject.js";
import { parseStageMeta, stagedPathForMeta } from "./meta.js";
import { validateSettings, type WowSettings } from "./settings.js";
import { WOW_MANIFEST } from "./manifest.js";

export interface WowPluginOptions {
  /** Absolute roots: WoW install, `<app_data>/staging/wow`, app data. */
  roots: WowRoots;
  /** Machine id stamped into metas; defaults to `MachineContext`. */
  machineId?: string;
  /** Current time in ms; defaults to `Date.now`. Injectable for tests. */
  now?: () => number;
  /** Settings (partial or raw); normalized via `validateSettings`. */
  settings?: unknown;
  /** Pre-built jail; defaults to `new WowJail(roots)`. */
  jail?: WowJail;
  /** Discovery filesystem; defaults to the jailed-layer adapter. */
  discoveryFs?: DiscoveryFs;
}

export class WowPlugin implements SyncPlugin {
  readonly id = WOW_MANIFEST.id;
  readonly folderId = WOW_MANIFEST.folderId;
  readonly executables = WOW_MANIFEST.executables;

  private readonly roots: WowRoots;
  private readonly jail: WowJail;
  private readonly discoveryFs: DiscoveryFs;
  private readonly settings: WowSettings;
  private readonly machineId: string;
  private readonly now: () => number;

  constructor(options: WowPluginOptions) {
    this.roots = options.roots;
    this.jail = options.jail ?? new WowJail(options.roots);
    this.discoveryFs = options.discoveryFs ?? nodeDiscoveryFs;
    this.settings = validateSettings(options.settings ?? undefined);
    this.machineId = options.machineId ?? getMachineContext().machineId;
    this.now = options.now ?? Date.now;
  }

  /** Discover installed flavors (with `WTF/`) under the install root. */
  async detect(): Promise<DiscoveredInstall[]> {
    return discoverInstalls(this.roots.wowRoot, this.discoveryFs);
  }

  /** Report from the most recent {@link extract} call, if any. */
  lastExtractReport: ExtractReport | undefined;
  /** Report from the most recent {@link inject} call, if any. */
  lastInjectReport: InjectReport | undefined;

  /** Game → staging for every enabled flavor. */
  async extract(): Promise<void> {
    this.lastExtractReport = await extractWow({
      jail: this.jail,
      installRoot: this.roots.wowRoot,
      discoveryFs: this.discoveryFs,
      settings: this.settings,
      machineId: this.machineId,
      now: this.now,
    });
  }

  /** Staging → game, honouring staleness and Class A/B rules. */
  async inject(): Promise<void> {
    this.lastInjectReport = await injectWow({
      jail: this.jail,
      installRoot: this.roots.wowRoot,
      settings: this.settings,
      machineId: this.machineId,
      now: this.now,
    });
  }

  /**
   * Absolute game-file paths `inject()` may overwrite: one per staged
   * meta whose flavor directory exists locally. The supervisor
   * snapshots these (rolling `.bak`) before calling `inject()`.
   */
  async getInjectTargets(): Promise<string[]> {
    const targets: string[] = [];
    const stagedFiles = await this.jail.walkFiles("staging", "");
    for (const metaRelative of stagedFiles
      .filter((rel) => rel.endsWith(".meta.json"))
      .sort()) {
      if (stagedPathForMeta(metaRelative) === undefined) continue;
      let meta;
      try {
        meta = parseStageMeta((await this.jail.readFile("staging", metaRelative)).toString("utf8"));
      } catch {
        continue;
      }
      const flavorStat = await this.jail.stat("wow", meta.flavor);
      if (!flavorStat?.isDirectory()) continue;
      targets.push(await this.jail.resolve("wow", `${meta.flavor}/${meta.sourceRelativePath}`));
    }
    return targets;
  }
}
