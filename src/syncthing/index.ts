/**
 * Syncthing sidecar: REST client, `config.xml` first-boot parsing,
 * and the orphan-safe child-process supervisor. No real Syncthing
 * binary is required by any test — see `test/syncthing-*.test.ts`.
 */
export * from "./client.js";
export * from "./config-parse.js";
export * from "./errors.js";
export * from "./supervisor.js";
