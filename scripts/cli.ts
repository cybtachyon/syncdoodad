/**
 * Thin entry for the `syncdoodad` CLI worker (TASK-011).
 *
 * Run as: `pnpm run tsx -- scripts/cli.ts <command> [flags]`
 * (equivalently `npm run tsx -- scripts/cli.ts …`).
 */
import { main } from "../src/cli.js";

process.exitCode = await main();
