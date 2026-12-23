/**
 * Game-process watchdog: keep live game folders out of Syncthing.
 *
 * Polls an injectable {@link ProcessSource} on an injectable
 * {@link Clock}:
 *
 *  - `stopped → running`: pause the plugin's staging folder
 *    immediately (via the injected `pauseFolder`).
 *  - `running → stopped`: start the 3 s exit debounce
 *    (`EXIT_DEBOUNCE_MS`, configurable). If the process reappears
 *    inside the window the debounce is cancelled and no extract
 *    runs. On expiry, run the plugin's `extract()`, then unpause.
 *    An extract failure leaves the folder paused (no unpause) and
 *    is reported via `onError`.
 *
 * Error routing: the debounce handler catches everything and routes
 * it to `onError(error, { phase })`, and the `debounce()` call also
 * supplies an `onError` safety net for anything escaping the handler
 * on the fire-and-forget timer path. `pollOnce()` consequently never
 * rejects. A pause failure is retried on the next poll while the
 * game is still running; a failed pause does not change the state.
 *
 * `start()`/`stop()` manage the poll timer only; `pollOnce()` may
 * also be called directly (tests do this with a fake clock).
 */
import {
  DEFAULT_POLL_INTERVAL_MS,
  EXIT_DEBOUNCE_MS,
  SystemClock,
  debounce,
  type Clock,
} from "../core/time.js";
import { InvalidArgumentError } from "../core/errors.js";
import { DEFAULT_GAME_EXECUTABLES, type SyncPlugin } from "./plugin.js";
import {
  findGameProcesses,
  type ProcessSource,
} from "./process-source.js";

export type WatchdogState = "stopped" | "running" | "debouncing";

export type WatchdogErrorPhase = "poll" | "pause" | "unpause" | "extract" | "callback";

export interface WatchdogErrorContext {
  pluginId: string;
  folderId: string;
  phase: WatchdogErrorPhase;
}

export type WatchdogErrorHandler = (error: unknown, context: WatchdogErrorContext) => void;
export type WatchdogStateChangeHandler = (
  state: WatchdogState,
  previous: WatchdogState,
) => void;

export interface WatchdogOptions {
  plugin: SyncPlugin;
  processSource: ProcessSource;
  /** Pause the staging folder; typically `client.setFolderPaused(id, true)`. */
  pauseFolder(folderId: string): Promise<void> | void;
  /** Unpause the staging folder after a successful `extract()`. */
  unpauseFolder(folderId: string): Promise<void> | void;
  clock?: Clock;
  /** Poll interval; defaults to 1000 ms. */
  pollIntervalMs?: number;
  /** Exit debounce; defaults to `EXIT_DEBOUNCE_MS` (3000 ms). */
  exitDebounceMs?: number;
  /** Override `plugin.executables`; defaults to the plugin's, then
   * {@link DEFAULT_GAME_EXECUTABLES}. */
  executables?: readonly string[];
  /** Override `plugin.gamePaths`. */
  gamePaths?: readonly string[];
  /** Case-insensitive executable matching (Windows). Defaults to
   * `process.platform === "win32"`. */
  caseInsensitive?: boolean;
  onError?: WatchdogErrorHandler;
  onStateChange?: WatchdogStateChangeHandler;
  /** Called after a successful `extract()` + unpause, i.e. when the
   * folder is safe to inject into again. */
  onStopped?: () => Promise<void> | void;
}

export class Watchdog {
  private readonly plugin: SyncPlugin;
  private readonly processSource: ProcessSource;
  private readonly pauseFolderFn: (folderId: string) => Promise<void> | void;
  private readonly unpauseFolderFn: (folderId: string) => Promise<void> | void;
  private readonly clock: Clock;
  private readonly pollIntervalMs: number;
  private readonly executables: readonly string[];
  private readonly gamePaths: readonly string[];
  private readonly caseInsensitive: boolean;
  private readonly onErrorHandler: WatchdogErrorHandler | undefined;
  private readonly onStateChangeHandler: WatchdogStateChangeHandler | undefined;
  private readonly onStoppedHandler: (() => Promise<void> | void) | undefined;

  private state: WatchdogState = "stopped";
  /** Incremented on every transition that invalidates a pending
   * debounce / in-flight extract, so stale callbacks do nothing. */
  private epoch = 0;
  private pauseConfirmed = false;
  private started = false;
  private pollTimer: unknown;

  private readonly debouncedExit: ReturnType<typeof debounce<[number]>>;

  constructor(options: WatchdogOptions) {
    if (typeof options.plugin?.id !== "string" || options.plugin.id.length === 0) {
      throw new InvalidArgumentError("Watchdog requires a plugin with a non-empty id");
    }
    if (typeof options.plugin.folderId !== "string" || options.plugin.folderId.length === 0) {
      throw new InvalidArgumentError("Watchdog requires a plugin with a non-empty folderId");
    }
    if (typeof options.processSource?.listProcesses !== "function") {
      throw new InvalidArgumentError("Watchdog requires a ProcessSource");
    }
    if (typeof options.pauseFolder !== "function" || typeof options.unpauseFolder !== "function") {
      throw new InvalidArgumentError("Watchdog requires pauseFolder and unpauseFolder functions");
    }
    this.plugin = options.plugin;
    this.processSource = options.processSource;
    this.pauseFolderFn = options.pauseFolder;
    this.unpauseFolderFn = options.unpauseFolder;
    this.clock = options.clock ?? new SystemClock();
    this.pollIntervalMs = Math.max(1, options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS);
    this.executables = options.executables ?? options.plugin.executables ?? DEFAULT_GAME_EXECUTABLES;
    this.gamePaths = options.gamePaths ?? options.plugin.gamePaths ?? [];
    this.caseInsensitive = options.caseInsensitive ?? process.platform === "win32";
    this.onErrorHandler = options.onError;
    this.onStateChangeHandler = options.onStateChange;
    this.onStoppedHandler = options.onStopped;

    // The handler catches everything itself (see the module header);
    // the `onError` argument is a safety net for anything escaping it
    // on the fire-and-forget timer path.
    this.debouncedExit = debounce(async (scheduledEpoch: number) => {
      await this.handleDebounceExpiry(scheduledEpoch);
    }, Math.max(0, options.exitDebounceMs ?? EXIT_DEBOUNCE_MS), this.clock, (error) => {
      this.reportError(error, "callback");
    });
  }

  getState(): WatchdogState {
    return this.state;
  }

  /** The game process is present, or an exit debounce is pending. */
  isGameRunning(): boolean {
    return this.state === "running" || this.state === "debouncing";
  }

  isDebouncing(): boolean {
    return this.state === "debouncing" && this.debouncedExit.pending();
  }

  get pluginId(): string {
    return this.plugin.id;
  }

  get folderId(): string {
    return this.plugin.folderId;
  }

  /** Begin polling on the clock. Idempotent. The first poll runs
   * after one `pollIntervalMs`, not immediately — use `pollOnce()`
   * for an immediate check. */
  start(): void {
    if (this.started) return;
    this.started = true;
    this.schedulePoll();
  }

  /** Stop polling and cancel any pending exit debounce. Idempotent. */
  stop(): void {
    this.started = false;
    if (this.pollTimer !== undefined) {
      this.clock.clearTimeout(this.pollTimer);
      this.pollTimer = undefined;
    }
    this.debouncedExit.cancel();
  }

  /**
   * Poll once and apply the state machine. Never rejects: source,
   * pause, and callback failures are routed to `onError`.
   */
  async pollOnce(): Promise<void> {
    try {
      await this.pollOnceInternal();
    } catch (error) {
      this.reportError(error, "poll");
    }
  }

  private async pollOnceInternal(): Promise<void> {
    let processes;
    try {
      processes = await this.processSource.listProcesses();
    } catch (error) {
      this.reportError(error, "poll");
      return;
    }
    const running = findGameProcesses(processes, {
      executables: this.executables,
      gamePaths: this.gamePaths,
      caseInsensitive: this.caseInsensitive,
    }).length > 0;

    if (running) {
      if (this.state !== "running") {
        // Reappearance during a debounce cancels the pending extract.
        this.epoch++;
        this.debouncedExit.cancel();
        this.setState("running");
        this.pauseConfirmed = false;
      }
      if (!this.pauseConfirmed) {
        try {
          await this.pauseFolderFn(this.plugin.folderId);
          this.pauseConfirmed = true;
        } catch (error) {
          // Stay `running`; the next poll retries the pause.
          this.reportError(error, "pause");
        }
      }
      return;
    }

    if (this.state === "running") {
      this.epoch++;
      this.pauseConfirmed = false;
      this.setState("debouncing");
      this.debouncedExit(this.epoch);
    }
    // `debouncing`: leave the timer alone — only a reappearance
    // cancels it. `stopped`: nothing to do.
  }

  private async handleDebounceExpiry(scheduledEpoch: number): Promise<void> {
    // Stale if the game relaunched (epoch advanced) or we are no
    // longer waiting out a debounce.
    if (scheduledEpoch !== this.epoch || this.state !== "debouncing") return;
    this.setState("stopped");
    try {
      await this.plugin.extract();
    } catch (error) {
      // Leave the folder paused: no unpause, and `onStopped` is not
      // called, so the supervisor will not inject into a paused
      // folder on this exit.
      this.reportError(error, "extract");
      return;
    }
    if (scheduledEpoch !== this.epoch) return; // relaunched mid-extract
    try {
      await this.unpauseFolderFn(this.plugin.folderId);
    } catch (error) {
      this.reportError(error, "unpause");
      return;
    }
    if (scheduledEpoch !== this.epoch) return;
    if (this.onStoppedHandler !== undefined) {
      try {
        await this.onStoppedHandler();
      } catch (error) {
        this.reportError(error, "callback");
      }
    }
  }

  private schedulePoll(): void {
    if (!this.started) return;
    this.pollTimer = this.clock.setTimeout(() => {
      void this.pollOnce().then(() => this.schedulePoll());
    }, this.pollIntervalMs);
  }

  private setState(next: WatchdogState): void {
    if (next === this.state) return;
    const previous = this.state;
    this.state = next;
    if (this.onStateChangeHandler !== undefined) {
      try {
        this.onStateChangeHandler(next, previous);
      } catch (error) {
        this.reportError(error, "callback");
      }
    }
  }

  private reportError(error: unknown, phase: WatchdogErrorPhase): void {
    if (this.onErrorHandler === undefined) return;
    try {
      this.onErrorHandler(error, {
        pluginId: this.plugin.id,
        folderId: this.plugin.folderId,
        phase,
      });
    } catch {
      // A faulty error handler must never escape a timer callback.
    }
  }
}
