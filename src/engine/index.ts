/**
 * Sync engine: process detection, the game watchdog (pause on
 * launch / extract + unpause after the exit debounce), rolling
 * `.bak` snapshots, and the supervisor that injects incoming
 * syncs only while the game is stopped.
 */
export * from "./plugin.js";
export * from "./process-source.js";
export * from "./snapshot.js";
export * from "./supervisor.js";
export * from "./watchdog.js";
