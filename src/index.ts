/**
 * Public barrel for Sync Doodad.
 *
 * `VERSION` must stay in sync with `package.json`'s `version`; the smoke
 * test (test/smoke.test.ts) enforces that.
 */
export const VERSION = "0.1.0";

export * from "./core/index.js";
export * from "./engine/index.js";
export * from "./lua/index.js";
export * from "./syncthing/index.js";
