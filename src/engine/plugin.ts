/**
 * The plugin surface the engine (watchdog + supervisor) drives.
 *
 * Plugins own game-specific knowledge; the engine owns timing,
 * Syncthing pause/unpause, per-plugin serialization, and snapshots.
 * A plugin is deliberately small: the watchdog calls `extract()` on
 * game exit (after the 3 s debounce), and the supervisor calls
 * `inject()` when incoming sync events arrive while the game is
 * stopped. Pure logic only — no `fs`/`child_process` in plugin code
 * that runs inside a QuickJS worker; host-side plugins (TASK-009)
 * go through the `nshm:*` capabilities.
 *
 * `getInjectTargets()` is optional. When present, the supervisor
 * snapshots each returned game-file path with rolling `.bak`
 * backups before calling `inject()`. When absent, `inject()` runs
 * without a pre-snapshot (the plugin is responsible for its own
 * safety, or it overwrites nothing).
 */

/** Executable basenames that indicate the game is running by default. */
export const DEFAULT_GAME_EXECUTABLES: readonly string[] = [
  "Wow.exe",
  "WowClassic.exe",
];

export interface SyncPlugin {
  /** Stable plugin id, e.g. `"wow"`. */
  id: string;
  /** Syncthing folder id for this plugin's staging directory. */
  folderId: string;
  /** Executable basenames that mean "game running"; defaults to
   * {@link DEFAULT_GAME_EXECUTABLES}. */
  executables?: readonly string[];
  /** Game install paths for the `wine64-preloader` heuristic: a
   * preloader whose args contain one of these paths counts as the
   * game running. */
  gamePaths?: readonly string[];
  /** Game → staging. Called by the watchdog after the exit debounce. */
  extract(): Promise<void> | void;
  /** Staging → game. Called by the supervisor only while the game
   * is stopped, under the per-plugin mutex. */
  inject(): Promise<void> | void;
  /** Game files `inject()` may overwrite; snapshotted before inject. */
  getInjectTargets?(): string[] | Promise<string[]>;
}
