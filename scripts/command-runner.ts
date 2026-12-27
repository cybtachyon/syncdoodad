/**
 * Shared synchronous command runner for the `nsh package` release
 * scripts (`package-windows.ts`, `package-linux.ts`).
 *
 * Previously each script carried a verbatim copy of `CommandResult` /
 * `CommandRunner` / `defaultCommandRunner` / `runChecked`. The pair is
 * injected into the packaging functions so tests use fakes; the real
 * implementation spawns via `spawnSync` and `runChecked` turns a spawn
 * error or non-zero exit into a thrown `Error`.
 */
import { spawnSync } from "node:child_process";

export interface CommandResult {
  status: number | null;
  stdout: string;
  stderr: string;
  error?: Error;
}

/** Spawn one command synchronously; tests inject fakes instead. */
export type CommandRunner = (
  command: string,
  args: readonly string[],
  options?: { cwd?: string },
) => CommandResult;

export function defaultCommandRunner(
  command: string,
  args: readonly string[],
  options: { cwd?: string } = {},
): CommandResult {
  const result = spawnSync(command, [...args], {
    cwd: options.cwd,
    encoding: "utf8",
  });
  return {
    status: result.status,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
    ...(result.error !== undefined ? { error: result.error } : {}),
  };
}

export function runChecked(run: CommandRunner, command: string, args: readonly string[], cwd: string): void {
  const result = run(command, args, { cwd });
  if (result.error !== undefined) {
    throw new Error(`failed to run ${command} ${args.join(" ")}: ${result.error.message}`);
  }
  if (result.status !== 0) {
    throw new Error(
      `${command} ${args.join(" ")} exited ${result.status ?? "unknown"}: ${result.stderr.trim()}`,
    );
  }
}
