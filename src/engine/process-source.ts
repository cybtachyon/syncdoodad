/**
 * Process enumeration and game matching for the watchdog.
 *
 * `ProcessSource` is the only place that knows how processes are
 * listed; the watchdog only ever sees {@link ProcessInfo}. The
 * production source parses `ps -eo pid,comm,args` (Unix) and
 * `tasklist /FO CSV` (Windows) through an injectable runner, so
 * tests use {@link FakeProcessSource} and never spawn a real
 * process for timing.
 *
 * Matching is deliberately strict: a process matches only when its
 * executable *basename* (case-insensitive on Windows) is in the
 * configured executable list. There is no fuzzy substring search
 * over full command lines — a process named `notwow.exe`, or an
 * unrelated process whose args mention `Wow.exe`, does not match.
 * The single exception is the Wine/Proton heuristic: a
 * `wine64-preloader` counts only when one of its args contains a
 * configured game path.
 */
import { execFile } from "node:child_process";
import { promisify } from "node:util";

export interface ProcessInfo {
  pid: number;
  /** Executable name (comm on Unix, image name on Windows), as listed. */
  executable: string;
  /** Argument list when the source provides one (Unix `ps`); empty on Windows. */
  args: string[];
  /** Raw argument string when the source provides one. */
  commandLine?: string;
}

export interface ProcessSource {
  listProcesses(): Promise<ProcessInfo[]>;
}

/** Run a command and return its stdout. Injectable for tests. */
export type CommandRunner = (command: string, args: string[]) => Promise<string>;

const execFileAsync = promisify(execFile);

const defaultRunner: CommandRunner = async (command, args) => {
  const { stdout } = await execFileAsync(command, args);
  return stdout;
};

export interface SysinfoProcessSourceOptions {
  runner?: CommandRunner;
  /** Defaults to `process.platform`. */
  platform?: NodeJS.Platform;
}

/** Dependency-free process listing via `ps` / `tasklist`. */
export class SysinfoProcessSource implements ProcessSource {
  private readonly runner: CommandRunner;
  private readonly platform: NodeJS.Platform;

  constructor(options: SysinfoProcessSourceOptions = {}) {
    this.runner = options.runner ?? defaultRunner;
    this.platform = options.platform ?? process.platform;
  }

  async listProcesses(): Promise<ProcessInfo[]> {
    if (this.platform === "win32") {
      const output = await this.runner("tasklist", ["/FO", "CSV"]);
      return parseTasklistCsv(output);
    }
    const output = await this.runner("ps", ["-eo", "pid,comm,args"]);
    return parsePsOutput(output);
  }
}

/**
 * Mutable in-memory process list for tests. `listProcesses()` returns
 * defensive copies so a caller mutating a result cannot corrupt the
 * fixture.
 */
export class FakeProcessSource implements ProcessSource {
  private processes: ProcessInfo[];

  constructor(initial: ProcessInfo[] = []) {
    this.processes = initial.map(copyProcessInfo);
  }

  setProcesses(processes: ProcessInfo[]): void {
    this.processes = processes.map(copyProcessInfo);
  }

  add(process: ProcessInfo): void {
    this.processes.push(copyProcessInfo(process));
  }

  removeByPid(pid: number): boolean {
    const before = this.processes.length;
    this.processes = this.processes.filter((process) => process.pid !== pid);
    return this.processes.length !== before;
  }

  clear(): void {
    this.processes = [];
  }

  async listProcesses(): Promise<ProcessInfo[]> {
    return this.processes.map(copyProcessInfo);
  }
}

function copyProcessInfo(process: ProcessInfo): ProcessInfo {
  const copy: ProcessInfo = { pid: process.pid, executable: process.executable, args: [...process.args] };
  if (process.commandLine !== undefined) copy.commandLine = process.commandLine;
  return copy;
}

/** Split `path` on `/` and `\` and return the final segment. */
export function executableBasename(name: string): string {
  const parts = name.split(/[/\\]/);
  return parts[parts.length - 1] ?? name;
}

function splitShellWords(text: string): string[] {
  const words: string[] = [];
  let current = "";
  let quote: "'" | '"' | undefined;
  let escaped = false;
  let started = false;
  for (const char of text) {
    if (escaped) {
      current += char;
      escaped = false;
      started = true;
      continue;
    }
    if (char === "\\" && quote !== "'") {
      escaped = true;
      started = true;
      continue;
    }
    if (quote !== undefined) {
      if (char === quote) quote = undefined;
      else current += char;
      started = true;
      continue;
    }
    if (char === "'" || char === '"') {
      quote = char;
      started = true;
      continue;
    }
    if (/\s/.test(char)) {
      if (started) {
        words.push(current);
        current = "";
        started = false;
      }
      continue;
    }
    current += char;
    started = true;
  }
  if (started) words.push(current);
  return words;
}

/** Parse `ps -eo pid,comm,args` output (header tolerated). */
export function parsePsOutput(output: string): ProcessInfo[] {
  const processes: ProcessInfo[] = [];
  for (const line of output.split(/\r?\n/)) {
    const match = /^\s*(\d+)\s+(\S+)(?:\s+(.*\S))?\s*$/.exec(line);
    if (match === null) continue; // header or blank line
    const pid = Number(match[1]);
    const executable = match[2];
    if (!Number.isInteger(pid) || executable === undefined) continue;
    const rest = match[3] ?? "";
    const process: ProcessInfo = {
      pid,
      executable,
      args: rest.length > 0 ? splitShellWords(rest) : [],
    };
    if (rest.length > 0) process.commandLine = rest;
    processes.push(process);
  }
  return processes;
}

function parseCsvLine(line: string): string[] {
  const fields: string[] = [];
  let current = "";
  let inQuotes = false;
  for (let index = 0; index < line.length; index++) {
    const char = line[index] as string;
    if (inQuotes) {
      if (char === '"') {
        if (line[index + 1] === '"') {
          current += '"';
          index++;
        } else {
          inQuotes = false;
        }
      } else {
        current += char;
      }
    } else if (char === '"') {
      inQuotes = true;
    } else if (char === ",") {
      fields.push(current);
      current = "";
    } else {
      current += char;
    }
  }
  fields.push(current);
  return fields;
}

/** Parse `tasklist /FO CSV` output (header tolerated). `tasklist`
 * reports no arguments, so `args` is always empty. */
export function parseTasklistCsv(output: string): ProcessInfo[] {
  const processes: ProcessInfo[] = [];
  for (const line of output.split(/\r?\n/)) {
    if (line.trim().length === 0) continue;
    const fields = parseCsvLine(line);
    const first = fields[0] ?? "";
    if (/^image name$/i.test(first.trim())) continue; // header
    const pid = Number(fields[1]);
    if (first.trim().length === 0 || !Number.isInteger(pid)) continue;
    processes.push({ pid, executable: first, args: [] });
  }
  return processes;
}

export interface GameMatchOptions {
  /** Executable basenames to match. */
  executables: readonly string[];
  /** Install paths for the `wine64-preloader` heuristic. */
  gamePaths?: readonly string[];
  /** Case-insensitive basename comparison (Windows). Defaults to false. */
  caseInsensitive?: boolean;
}

function basenameEquals(actual: string, expected: string, caseInsensitive: boolean): boolean {
  return caseInsensitive
    ? actual.toLowerCase() === expected.toLowerCase()
    : actual === expected;
}

/**
 * Whether `process` is the game. Basename match against
 * `executables`, or the Wine heuristic: a `wine64-preloader` whose
 * args contain a configured game path. A bare `wine64-preloader`
 * (other games under Wine/Proton) and any command-line substring
 * mention do not match.
 */
export function isGameProcess(process: ProcessInfo, options: GameMatchOptions): boolean {
  const caseInsensitive = options.caseInsensitive ?? false;
  const base = executableBasename(process.executable);
  // `wine64-preloader` is deliberately excluded from the plain
  // basename check below: a bare preloader may be any game under
  // Wine/Proton, so it only counts via the game-path heuristic.
  if (
    !basenameEquals(base, "wine64-preloader", caseInsensitive) &&
    options.executables.some((name) => basenameEquals(base, executableBasename(name), caseInsensitive))
  ) {
    return true;
  }
  if (basenameEquals(base, "wine64-preloader", caseInsensitive)) {
    for (const gamePath of options.gamePaths ?? []) {
      const normalized = gamePath.replace(/\/+$/, "");
      if (normalized.length === 0) continue;
      if (process.args.some((arg) => arg.includes(normalized))) return true;
    }
  }
  return false;
}

/** All matching processes, in source order, with their explicit PIDs. */
export function findGameProcesses(
  processes: readonly ProcessInfo[],
  options: GameMatchOptions,
): ProcessInfo[] {
  return processes.filter((process) => isGameProcess(process, options));
}
