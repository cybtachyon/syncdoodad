/**
 * Supervisor: owns the plugins, the Syncthing sidecar, and one
 * {@link Watchdog} per plugin.
 *
 * On a `FolderCompletion` / `ItemFinished` event for a plugin's
 * staging folder, while the game is NOT running: acquire the
 * per-plugin {@link Mutex}, snapshot the plugin's inject targets
 * to rolling `.bak` backups, run `inject()`, release the lock.
 * While the game IS running (including during the exit debounce)
 * the work is deferred: the plugin id is remembered and retried
 * when the game stops (watchdog `onStopped`) or on the next event.
 *
 * Failure isolation: a plugin's error is reported via `onError`
 * and never rejects `handleEvent()` / the event poll, so one
 * plugin cannot crash the others. A snapshot failure aborts that
 * plugin's inject (injecting without a backup is unsafe); an
 * inject failure leaves the pending flag set so a later event or
 * exit retries it.
 *
 * `start()` starts the Syncthing supervisor, then the watchdogs,
 * then the event poll. `stop()` is idempotent and stops all three
 * in reverse order. Tests inject a fake process source, a fake
 * clock, and a stub Syncthing control — no real Syncthing binary.
 */
import { Mutex } from "../core/lock.js";
import { InvalidArgumentError } from "../core/errors.js";
import { DEFAULT_POLL_INTERVAL_MS, SystemClock, type Clock } from "../core/time.js";
import {
  SyncthingClient,
  type GetEventsResult,
  type SyncEvent,
} from "../syncthing/client.js";
import { DEFAULT_MAX_BACKUPS, snapshotFile } from "./snapshot.js";
import type { SyncPlugin } from "./plugin.js";
import type { ProcessSource } from "./process-source.js";
import { Watchdog, type WatchdogErrorPhase } from "./watchdog.js";

/** Minimal Syncthing surface the supervisor needs. The real
 * `SyncthingSupervisor` satisfies this; tests supply a fake. */
export interface SyncthingControl {
  start(): Promise<unknown>;
  stop(): Promise<void>;
  getClient(): SyncthingClient | undefined;
}

export type SupervisorErrorPhase =
  | WatchdogErrorPhase
  | "inject"
  | "inject-targets"
  | "snapshot"
  | "event-poll"
  | "syncthing";

export interface SupervisorErrorContext {
  pluginId?: string;
  folderId?: string;
  phase: SupervisorErrorPhase;
  event?: SyncEvent;
}

export type SupervisorErrorHandler = (
  error: unknown,
  context: SupervisorErrorContext,
) => void;

export type SnapshotFn = (path: string, maxBackups: number) => Promise<string | undefined>;

/** Default `getEvents` long-poll timeout for the event poll loop.
 * Deliberately shorter than the client's own default (30 s): the loop
 * re-polls on {@link DEFAULT_POLL_INTERVAL_MS} and should not park
 * behind one long poll. */
export const DEFAULT_EVENT_POLL_TIMEOUT_SEC = 5;

export interface SupervisorOptions {
  plugins: SyncPlugin[];
  syncthing: SyncthingControl;
  processSource: ProcessSource;
  clock?: Clock;
  /** Watchdog poll interval (all plugins); defaults to 1000 ms. */
  pollIntervalMs?: number;
  /** Watchdog exit debounce; defaults to `EXIT_DEBOUNCE_MS`. */
  exitDebounceMs?: number;
  /** Event poll interval; defaults to 1000 ms. */
  eventPollIntervalMs?: number;
  /** `getEvents` long-poll timeout in seconds; defaults to 5. */
  eventPollTimeoutSec?: number;
  /** Rolling `.bak` backups per inject target; defaults to 3. */
  maxBackups?: number;
  /** Injectable snapshot implementation; defaults to {@link snapshotFile}. */
  snapshotFn?: SnapshotFn;
  onError?: SupervisorErrorHandler;
}

export class Supervisor {
  private readonly plugins: SyncPlugin[];
  private readonly syncthing: SyncthingControl;
  private readonly clock: Clock;
  private readonly pollIntervalMs: number;
  private readonly exitDebounceMs: number | undefined;
  private readonly eventPollIntervalMs: number;
  private readonly eventPollTimeoutSec: number;
  private readonly maxBackups: number;
  private readonly snapshotFn: SnapshotFn;
  private readonly onErrorHandler: SupervisorErrorHandler | undefined;

  private readonly watchdogs = new Map<string, Watchdog>();
  private readonly mutexes = new Map<string, Mutex>();
  private readonly pending = new Set<string>();
  private clientValue: SyncthingClient | undefined;

  private started = false;
  private syncthingStarted = false;
  private eventTimer: unknown;
  private since = 0;

  constructor(options: SupervisorOptions) {
    if (!Array.isArray(options.plugins) || options.plugins.length === 0) {
      throw new InvalidArgumentError("Supervisor requires at least one plugin");
    }
    if (typeof options.syncthing?.start !== "function" || typeof options.syncthing.stop !== "function") {
      throw new InvalidArgumentError("Supervisor requires a SyncthingControl");
    }
    if (typeof options.processSource?.listProcesses !== "function") {
      throw new InvalidArgumentError("Supervisor requires a ProcessSource");
    }
    const seen = new Set<string>();
    for (const plugin of options.plugins) {
      if (typeof plugin?.id !== "string" || plugin.id.length === 0) {
        throw new InvalidArgumentError("Every plugin requires a non-empty id");
      }
      if (seen.has(plugin.id)) {
        throw new InvalidArgumentError(`Duplicate plugin id: ${plugin.id}`);
      }
      seen.add(plugin.id);
    }
    this.plugins = [...options.plugins];
    this.syncthing = options.syncthing;
    this.clock = options.clock ?? new SystemClock();
    this.pollIntervalMs = Math.max(1, options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS);
    this.exitDebounceMs = options.exitDebounceMs;
    this.eventPollIntervalMs = Math.max(1, options.eventPollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS);
    this.eventPollTimeoutSec = Math.max(0, options.eventPollTimeoutSec ?? DEFAULT_EVENT_POLL_TIMEOUT_SEC);
    this.maxBackups = Math.max(0, options.maxBackups ?? DEFAULT_MAX_BACKUPS);
    this.snapshotFn =
      options.snapshotFn ??
      ((path, maxBackups) => snapshotFile(path, maxBackups));
    this.onErrorHandler = options.onError;

    for (const plugin of this.plugins) {
      this.mutexes.set(plugin.id, new Mutex());
      this.watchdogs.set(
        plugin.id,
        new Watchdog({
          plugin,
          processSource: options.processSource,
          pauseFolder: async (folderId) => {
            await this.getClientOrThrow().setFolderPaused(folderId, true);
          },
          unpauseFolder: async (folderId) => {
            await this.getClientOrThrow().setFolderPaused(folderId, false);
          },
          clock: this.clock,
          pollIntervalMs: this.pollIntervalMs,
          ...(this.exitDebounceMs !== undefined ? { exitDebounceMs: this.exitDebounceMs } : {}),
          onError: (error, context) => {
            this.reportError(error, {
              pluginId: context.pluginId,
              folderId: context.folderId,
              phase: context.phase,
            });
          },
          onStopped: () => this.flushDeferred(plugin.id),
        }),
      );
    }
  }

  getWatchdog(pluginId: string): Watchdog | undefined {
    return this.watchdogs.get(pluginId);
  }

  isGameRunning(pluginId: string): boolean {
    return this.watchdogs.get(pluginId)?.isGameRunning() ?? false;
  }

  /** Plugin ids with a deferred inject waiting for the game to stop. */
  pendingPlugins(): string[] {
    return [...this.pending];
  }

  isRunning(): boolean {
    return this.started;
  }

  /**
   * Start the Syncthing sidecar, the watchdogs, and the event poll.
   * Idempotent. On a Syncthing start failure the watchdogs are
   * stopped again and the error is thrown.
   */
  async start(): Promise<void> {
    if (this.started) return;
    try {
      const result = await this.syncthing.start();
      this.syncthingStarted = true;
      if (isSyncthingClientLike(result)) this.clientValue = result;
    } catch (error) {
      this.stopWatchdogs();
      this.reportError(error, { phase: "syncthing" });
      throw error;
    }
    for (const watchdog of this.watchdogs.values()) watchdog.start();
    this.started = true;
    this.scheduleEventPoll();
  }

  /** Stop the event poll, the watchdogs, and the Syncthing sidecar.
   * Idempotent. */
  async stop(): Promise<void> {
    this.started = false;
    if (this.eventTimer !== undefined) {
      this.clock.clearTimeout(this.eventTimer);
      this.eventTimer = undefined;
    }
    this.stopWatchdogs();
    if (this.syncthingStarted) {
      this.syncthingStarted = false;
      await this.syncthing.stop();
    }
  }

  /** Handle one event. Never rejects; errors go to `onError`. */
  async handleEvent(event: SyncEvent): Promise<void> {
    try {
      await this.handleEventInternal(event);
    } catch (error) {
      this.reportError(error, {
        pluginId: this.pluginForEvent(event)?.id,
        folderId: eventFolder(event),
        phase: "event-poll",
        event,
      });
    }
  }

  async handleEvents(events: readonly SyncEvent[]): Promise<void> {
    for (const event of events) {
      await this.handleEvent(event);
    }
  }

  /** Retry deferred injects (one plugin, or all pending). */
  async flushDeferred(pluginId?: string): Promise<void> {
    const ids = pluginId !== undefined ? [pluginId] : [...this.pending];
    for (const id of ids) {
      if (!this.pending.has(id)) continue;
      const plugin = this.plugins.find((candidate) => candidate.id === id);
      if (plugin !== undefined) await this.injectForPlugin(plugin);
    }
  }

  private async handleEventInternal(event: SyncEvent): Promise<void> {
    if (event.type !== "FolderCompletion" && event.type !== "ItemFinished") return;
    const plugin = this.plugins.find((candidate) => candidate.folderId === event.folder);
    if (plugin === undefined) return;
    if (this.isGameRunning(plugin.id)) {
      this.pending.add(plugin.id);
      return;
    }
    await this.injectForPlugin(plugin);
  }

  private async injectForPlugin(plugin: SyncPlugin): Promise<void> {
    const mutex = this.mutexes.get(plugin.id);
    if (mutex === undefined) return;
    await mutex.runExclusive(async () => {
      // Re-check inside the lock: the game may have launched while
      // this inject was queued behind an earlier one.
      if (this.isGameRunning(plugin.id)) {
        this.pending.add(plugin.id);
        return;
      }
      let targets: string[] = [];
      if (plugin.getInjectTargets !== undefined) {
        try {
          targets = await plugin.getInjectTargets();
        } catch (error) {
          this.reportError(error, {
            pluginId: plugin.id,
            folderId: plugin.folderId,
            phase: "inject-targets",
          });
          return;
        }
      }
      for (const target of targets) {
        try {
          await this.snapshotFn(target, this.maxBackups);
        } catch (error) {
          // No backup, no inject: the old game file must survive.
          this.reportError(error, {
            pluginId: plugin.id,
            folderId: plugin.folderId,
            phase: "snapshot",
          });
          return;
        }
      }
      try {
        await plugin.inject();
      } catch (error) {
        // Keep any pending flag: a later event or exit retries.
        this.reportError(error, {
          pluginId: plugin.id,
          folderId: plugin.folderId,
          phase: "inject",
        });
        return;
      }
      this.pending.delete(plugin.id);
    });
  }

  private async pollEvents(): Promise<void> {
    const client = this.getClient();
    if (client === undefined) return;
    try {
      const result: GetEventsResult = await client.getEvents(this.since, this.eventPollTimeoutSec);
      this.since = result.nextSince;
      await this.handleEvents(result.events);
    } catch (error) {
      this.reportError(error, { phase: "event-poll" });
    }
  }

  private scheduleEventPoll(): void {
    if (!this.started) return;
    this.eventTimer = this.clock.setTimeout(() => {
      void this.pollEvents().then(() => this.scheduleEventPoll());
    }, this.eventPollIntervalMs);
  }

  private stopWatchdogs(): void {
    for (const watchdog of this.watchdogs.values()) watchdog.stop();
  }

  private getClient(): SyncthingClient | undefined {
    return this.clientValue ?? this.syncthing.getClient();
  }

  private getClientOrThrow(): SyncthingClient {
    const client = this.getClient();
    if (client === undefined) {
      throw new Error("Syncthing client is not available (supervisor not started)");
    }
    return client;
  }

  private pluginForEvent(event: SyncEvent): SyncPlugin | undefined {
    const folderId = eventFolder(event);
    if (folderId === undefined) return undefined;
    return this.plugins.find((candidate) => candidate.folderId === folderId);
  }

  private reportError(error: unknown, context: SupervisorErrorContext): void {
    if (this.onErrorHandler === undefined) return;
    try {
      this.onErrorHandler(error, context);
    } catch {
      // A faulty error handler must never escape a timer callback.
    }
  }
}

function eventFolder(event: SyncEvent): string | undefined {
  switch (event.type) {
    case "FolderCompletion":
    case "ItemFinished":
    case "FolderSummary":
      return event.folder;
    default:
      return undefined;
  }
}

function isSyncthingClientLike(value: unknown): value is SyncthingClient {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return typeof candidate["setFolderPaused"] === "function" && typeof candidate["getEvents"] === "function";
}
