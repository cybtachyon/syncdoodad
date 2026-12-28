/**
 * Shared fixture identity for the `pipeline-*.test.ts` packager tests.
 *
 * These constants are fixture *inputs*: each test writes its own fake
 * `nsh.json` (or passes `appName` / `id` directly) so the packagers can be
 * exercised without a real install. They are not assertions about the
 * repository's real `nsh.json` — that identity, including the
 * no-whitespace rule NSH imposes on the executable name, is pinned by
 * `test/nsh-identity.test.ts`. Keep this module the single place that
 * spells out the fixture identity so the four pipeline test files cannot
 * drift apart.
 */
export const APP_NAME = "SyncDoodad";
export const APP_ID = "com.cybtachyon.syncdoodad";
