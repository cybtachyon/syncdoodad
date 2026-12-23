/**
 * Syncthing sidecar supervisor.
 *
 * Spawns Syncthing as an isolated child on an ephemeral loopback
 * port (`--gui-address=127.0.0.1:0`), waits for it to write
 * `config.xml`, parses the port + API key once, and health-checks
 * `GET /rest/system/status`. All subsequent state comes from the
 * REST client / `/rest/events`, never from re-reading `config.xml`.
 *
 * Orphan prevention (mandatory — a killed host must never leave a
 * Go daemon holding file locks):
 *  - Unix: the child is spawned `detached: true` (its own process
 *    group), and `stop()` kills the whole group with
 *    `process.kill(-pid, "SIGKILL")`.
 *  - Windows: the child is spawned with `detached: true` (libuv maps
 *    this to `CREATE_NEW_PROCESS_GROUP`), and `stop()` kills the
 *    process tree with `taskkill /T /F`, falling back to
 *    `child.kill()`.
 *    The Rust host additionally assigns the child handle to a Win32
 *    Job Object with `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE` — that
 *    cannot be done from Node, so the TS supervisor still attempts
 *    the tree kill above as a second line of defense.
 *
 * `stop()` is idempotent. The spawner, clock, platform, and kill
 * primitives are injectable so tests never need a real Syncthing
 * binary.
 */
import { execFile, spawn } from "node:child_process";
import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";

import { SystemClock, type Clock } from "../core/time.js";
import {
  SyncthingClient,
  type SyncthingConfig,
  type SyncthingFolder,
} from "./client.js";
import {
  parseSyncthingConfig,
  type ParsedSyncthingConfig,
} from "./config-parse.js";
import { SyncthingConfigError, SyncthingError } from "./errors.js";

const execFileAsync = promisify(execFile);

/** Poll interval while waiting for `config.xml` / REST health. */
const DEFAULT_POLL_INTERVAL_MS = 100;
/** Give up starting the sidecar after this long. */
const DEFAULT_STARTUP_TIMEOUT_MS = 15_000;
/** Wait for exit after each kill attempt in `stop()`. */
const DEFAULT_KILL_TIMEOUT_MS = 5_000;

/** Minimal child-process surface the supervisor uses. */
export interface SpawnerChild {
  pid?: number;
  on(event: "exit", listener: (code: number | null, signal: string | null) => void): unknown;
  kill(signal?: string): boolean;
}

/** Injectable `spawn` replacement: `(command, args, options) => child`. */
export type Spawner = (
  command: string,
  args: string[],
  options: { detached?: boolean; windowsHide?: boolean },
) => SpawnerChild;

/** Injectable whole-tree kill, used on Windows (`taskkill /T /F`). */
export type TreeKill = (child: SpawnerChild) => Promise<void>;
/** Injectable process-group kill, used on Unix (`process.kill(-pid, "SIGKILL")`). */
export type ProcessGroupKill = (pid: number) => void;

export interface SyncthingSupervisorOptions {
  /** Syncthing home is `<appDataDir>/syncthing`. */
  appDataDir: string;
  /** Syncthing executable; defaults to `"syncthing"` (resolved via PATH). */
  binary?: string;
  spawner?: Spawner;
  fetchImpl?: typeof fetch;
  clock?: Clock;
  /** Platform to branch kill strategy on; defaults to `process.platform`. */
  platform?: NodeJS.Platform;
  pollIntervalMs?: number;
  startupTimeoutMs?: number;
  /** How long `stop()` waits for exit after each kill attempt. */
  killTimeoutMs?: number;
  treeKill?: TreeKill;
  processGroupKill?: ProcessGroupKill;
}

const defaultTreeKill: TreeKill = async (child) => {
  if (typeof child.pid !== "number") {
    throw new SyncthingError("Cannot taskkill a child with no pid");
  }
  await execFileAsync("taskkill", ["/PID", String(child.pid), "/T", "/F"]);
};

const defaultProcessGroupKill: ProcessGroupKill = (pid) => {
  process.kill(-pid, "SIGKILL");
};

const defaultSpawner: Spawner = (command, args, options) =>
  spawn(command, args, options) as unknown as SpawnerChild;

export class SyncthingSupervisor {
  private readonly appDataDir: string;
  private readonly binary: string;
  private readonly spawner: Spawner;
  private readonly fetchImpl: typeof fetch | undefined;
  private readonly clock: Clock;
  private readonly platform: NodeJS.Platform;
  private readonly pollIntervalMs: number;
  private readonly startupTimeoutMs: number;
  private readonly killTimeoutMs: number;
  private readonly treeKill: TreeKill;
  private readonly processGroupKill: ProcessGroupKill;

  private child: SpawnerChild | undefined;
  private client: SyncthingClient | undefined;
  private parsedConfig: ParsedSyncthingConfig | undefined;
  private exitInfo: { code: number | null; signal: string | null } | undefined;
  private exitPromise: Promise<void> | undefined;
  private resolveExit: (() => void) | undefined;

  constructor(options: SyncthingSupervisorOptions) {
    if (typeof options.appDataDir !== "string" || options.appDataDir.length === 0) {
      throw new SyncthingError("SyncthingSupervisor requires a non-empty appDataDir");
    }
    this.appDataDir = options.appDataDir;
    this.binary = options.binary ?? "syncthing";
    this.spawner = options.spawner ?? defaultSpawner;
    this.fetchImpl = options.fetchImpl;
    this.clock = options.clock ?? new SystemClock();
    this.platform = options.platform ?? process.platform;
    this.pollIntervalMs = Math.max(1, options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS);
    this.startupTimeoutMs = Math.max(0, options.startupTimeoutMs ?? DEFAULT_STARTUP_TIMEOUT_MS);
    this.killTimeoutMs = Math.max(0, options.killTimeoutMs ?? DEFAULT_KILL_TIMEOUT_MS);
    this.treeKill = options.treeKill ?? defaultTreeKill;
    this.processGroupKill = options.processGroupKill ?? defaultProcessGroupKill;
  }

  /** `<appDataDir>/syncthing` — the `--home` passed to the child. */
  getHomeDir(): string {
    return join(this.appDataDir, "syncthing");
  }

  isRunning(): boolean {
    return this.child !== undefined && this.exitInfo === undefined;
  }

  getClient(): SyncthingClient | undefined {
    return this.client;
  }

  getParsedConfig(): ParsedSyncthingConfig | undefined {
    return this.parsedConfig;
  }

  /**
   * Spawn Syncthing, wait for `config.xml`, then health-check the
   * REST API. Idempotent: returns the existing client if already
   * started. On any failure the child is killed before throwing.
   */
  async start(): Promise<SyncthingClient> {
    if (this.client !== undefined && this.isRunning()) {
      return this.client;
    }
    await mkdir(this.getHomeDir(), { recursive: true });
    const args = [
      "--no-browser",
      `--home=${this.getHomeDir()}`,
      "--gui-address=127.0.0.1:0",
    ];
    const child = this.spawner(this.binary, args, {
      detached: true,
      windowsHide: true,
    });
    this.child = child;
    this.exitInfo = undefined;
    this.exitPromise = new Promise<void>((resolvePromise) => {
      this.resolveExit = resolvePromise;
    });
    child.on("exit", (code, signal) => {
      this.exitInfo = { code, signal };
      this.resolveExit?.();
    });

    try {
      const parsed = await this.waitForConfig();
      const client = new SyncthingClient({
        baseUrl: parsed.baseUrl,
        apiKey: parsed.apiKey,
        ...(this.fetchImpl !== undefined ? { fetchImpl: this.fetchImpl } : {}),
      });
      await this.waitHealthy(client);
      this.parsedConfig = parsed;
      this.client = client;
      return client;
    } catch (cause) {
      await this.killChild();
      await this.waitForExit(this.killTimeoutMs);
      this.resetState();
      if (cause instanceof SyncthingError || cause instanceof SyncthingConfigError) {
        throw cause;
      }
      throw new SyncthingError("Failed to start Syncthing sidecar", { cause });
    }
  }

  /** Kill the child (whole group/tree) and wait for exit. Idempotent. */
  async stop(): Promise<void> {
    if (this.child === undefined) return;
    await this.killChild();
    if (!(await this.waitForExit(this.killTimeoutMs))) {
      // First attempt did not take — try once more before giving up.
      await this.killChild();
      await this.waitForExit(this.killTimeoutMs);
    }
    this.resetState();
  }

  /**
   * Idempotently ensure a Syncthing folder exists for a staging
   * directory, via a `GET /rest/config` → modify → `PUT /rest/config`
   * round trip that preserves all other folders and devices. A
   * second call with the same id/path/label performs no PUT.
   */
  async ensureFolder(
    folderId: string,
    path: string,
    label?: string,
  ): Promise<SyncthingFolder> {
    if (typeof folderId !== "string" || folderId.length === 0) {
      throw new SyncthingError("ensureFolder requires a non-empty folderId");
    }
    if (typeof path !== "string" || path.length === 0) {
      throw new SyncthingError("ensureFolder requires a non-empty path");
    }
    const client = this.client;
    if (client === undefined || !this.isRunning()) {
      throw new SyncthingError("ensureFolder requires a started Syncthing sidecar");
    }
    const config: SyncthingConfig = await client.getConfig();
    const existing = config.folders.find((folder) => folder.id === folderId);
    if (existing !== undefined) {
      const wantsLabel = label ?? existing.label ?? folderId;
      if (existing.path === path && existing.label === wantsLabel) {
        return existing;
      }
      const updated: SyncthingFolder = { ...existing, path, label: wantsLabel };
      await client.setConfig({
        ...config,
        folders: config.folders.map((folder) =>
          folder.id === folderId ? updated : folder,
        ),
      });
      return updated;
    }
    const created: SyncthingFolder = {
      id: folderId,
      label: label ?? folderId,
      path,
      type: "sendreceive",
      paused: false,
    };
    if (config.devices.length > 0) {
      created.devices = config.devices.map((device) => ({ id: device.deviceID }));
    }
    await client.setConfig({ ...config, folders: [...config.folders, created] });
    return created;
  }

  private async waitForConfig(): Promise<ParsedSyncthingConfig> {
    const configPath = join(this.getHomeDir(), "config.xml");
    return this.waitFor(`Timed out after ${this.startupTimeoutMs} ms waiting for ${configPath}`, async () => {
      if (this.exitInfo !== undefined) {
        throw new SyncthingError(
          `Syncthing exited before writing config.xml (code=${String(this.exitInfo.code)}, signal=${String(this.exitInfo.signal)})`,
        );
      }
      try {
        const xml = await readFile(configPath, "utf8");
        if (xml.trim().length > 0) {
          return parseSyncthingConfig(xml);
        }
        // Empty file: Syncthing is still writing it — fall through
        // to the deadline check and retry.
      } catch (cause) {
        if (cause instanceof SyncthingConfigError) {
          // A present-but-unparseable config.xml is not transient.
          throw cause;
        }
        // Missing file yet — Syncthing is still booting.
      }
      return undefined;
    });
  }

  private async waitHealthy(client: SyncthingClient): Promise<void> {
    await this.waitFor(
      `Timed out after ${this.startupTimeoutMs} ms waiting for Syncthing health check`,
      async () => {
        if (this.exitInfo !== undefined) {
          throw new SyncthingError(
            `Syncthing exited during health check (code=${String(this.exitInfo.code)}, signal=${String(this.exitInfo.signal)})`,
          );
        }
        try {
          await client.getSystemStatus();
          return true;
        } catch {
          // Not accepting REST yet — retry until the deadline.
        }
        return undefined;
      },
    );
  }

  /**
   * Poll `attempt` (which returns `undefined` while not ready, throws
   * on fatal errors, and returns a value when ready) until it succeeds
   * or `startupTimeoutMs` elapses. Shared by `waitForConfig` and
   * `waitHealthy`, which differ only in the probe and timeout message.
   */
  private async waitFor<T>(timeoutMessage: string, attempt: () => Promise<T | undefined>): Promise<T> {
    const deadline = this.clock.now() + this.startupTimeoutMs;
    for (;;) {
      const result = await attempt();
      if (result !== undefined) return result;
      if (this.clock.now() >= deadline) {
        throw new SyncthingError(timeoutMessage);
      }
      await this.clock.sleep(this.pollIntervalMs);
    }
  }

  /** Best-effort direct `child.kill()`; the exit listener settles state. */
  private killChildDirectly(child: SpawnerChild, signal?: string): void {
    try {
      child.kill(signal);
    } catch {
      // Child already gone.
    }
  }

  private async killChild(): Promise<void> {
    const child = this.child;
    if (child === undefined || this.exitInfo !== undefined) return;
    if (this.platform === "win32") {
      // Tree kill first; fall back to the direct kill if taskkill fails.
      try {
        await this.treeKill(child);
      } catch {
        // Fall through to child.kill().
      }
      if (this.exitInfo === undefined) {
        this.killChildDirectly(child);
      }
    } else {
      if (typeof child.pid === "number") {
        try {
          this.processGroupKill(child.pid);
        } catch {
          // ESRCH (group already gone) or EPERM — fall through.
        }
      }
      if (this.exitInfo === undefined) {
        this.killChildDirectly(child, "SIGKILL");
      }
    }
  }

  private async waitForExit(timeoutMs: number): Promise<boolean> {
    if (this.exitInfo !== undefined || this.exitPromise === undefined) return true;
    if (timeoutMs <= 0) return false;
    const outcome = await Promise.race([
      this.exitPromise.then(() => "exited" as const),
      this.clock.sleep(timeoutMs).then(() => "timeout" as const),
    ]);
    return outcome === "exited";
  }

  private resetState(): void {
    this.child = undefined;
    this.client = undefined;
    this.parsedConfig = undefined;
    this.exitInfo = undefined;
    this.exitPromise = undefined;
    this.resolveExit = undefined;
  }
}
