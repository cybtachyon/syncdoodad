/**
 * `syncdoodad` command-line entry point (headless worker).
 *
 * This is the runnable face of the same code paths the NSH host will
 * drive: WoW discovery / `extractWow` / `injectWow` (staging-only),
 * the engine `Supervisor` / `Watchdog`, the Syncthing sidecar, the
 * single-instance lock, and the machine fingerprint. No GUI is
 * involved. The real sync path is Syncthing; `sync-once --local-sync`
 * is an explicit offline/testing path that copies the staging tree
 * to a peer directory instead.
 *
 * Commands: `doctor`, `detect`, `extract`, `inject`, `sync-once`,
 * `watch` (plus `help`). Exit codes: `0` ok, `1` usage error,
 * `2` not found / not running, `3` sync error. Errors are printed to
 * stderr as `error[<code>]: <msg>`; with `--json`, stdout carries
 * exactly one JSON document.
 *
 * All side effects go through injectable {@link CliDeps} so tests can
 * drive `runCli()` in-process; `test/cli.integration.test.ts` also
 * spawns this CLI as a child process via tsx.
 */
import { execFile } from "node:child_process";
import { cp, mkdir, readFile, readdir, stat } from "node:fs/promises";
import { homedir as osHomedir } from "node:os";
import { dirname, isAbsolute, join, posix, relative, resolve, sep, win32 } from "node:path";
import { promisify } from "node:util";

import { AlreadyRunningError, InvalidArgumentError } from "./core/errors.js";
import { SingleInstanceLock } from "./core/lock.js";
import { getMachineContext, type MachineInfo } from "./core/machine.js";
import { snapshotFile } from "./engine/snapshot.js";
import { Supervisor, type SupervisorErrorContext } from "./engine/supervisor.js";
import { SysinfoProcessSource, type ProcessSource } from "./engine/process-source.js";
import { Watchdog, type WatchdogErrorContext } from "./engine/watchdog.js";
import { SyncthingSupervisor } from "./syncthing/supervisor.js";
import {
  discoverInstalls,
  enumerateAddons,
  type DiscoveredAddon,
  type DiscoveredInstall,
} from "../plugins/wow/discover.js";
import { extractWow, type ExtractReport } from "../plugins/wow/extract.js";
import { injectWow, type InjectReport } from "../plugins/wow/inject.js";
import { WowJail } from "../plugins/wow/jailed-fs.js";
import { WowPlugin } from "../plugins/wow/plugin.js";
import { validateSettings, type WowSettings } from "../plugins/wow/settings.js";
import { VERSION } from "./index.js";

const execFileAsync = promisify(execFile);

/** Exit codes (see module header). */
export const EXIT_OK = 0;
export const EXIT_USAGE = 1;
export const EXIT_NOT_FOUND = 2;
export const EXIT_SYNC_ERROR = 3;

/** Every command, in help order. */
export const CLI_COMMANDS = ["doctor", "detect", "extract", "inject", "sync-once", "watch"] as const;
export type CliCommand = (typeof CLI_COMMANDS)[number];

export const HELP_TEXT = `syncdoodad ${VERSION} — sync game save data (WoW first) via Syncthing staging

Usage: syncdoodad <command> [flags]

Commands:
  doctor       Report node/syncthing, discovered flavors/add-ons, paths, machineId
  detect       Print discovered installs and add-ons as JSON
  extract      Run WoW extract (game -> staging), print per-file results
  inject       Run WoW inject (staging -> game, snapshot first), print counts
  sync-once    One-shot extract -> (optional local peer copy) -> inject
  watch        Acquire the single-instance lock and run the watchdog/supervisor
               loop until SIGINT/SIGTERM

Global flags:
  --config <path>      JSON config: wowDir, appData, syncthingPath, debounceMs, settings
  --wow-dir <path>     WoW install root (overrides config / auto-discovery)
  --app-data <path>    App-data root (overrides config / OS default)
  --syncthing-path <p> Syncthing binary (overrides config / PATH lookup)
  --json               Print machine-readable JSON on stdout
  --verbose            Extra progress lines on stderr
  --help, -h           Show this help

Command flags:
  sync-once --peer-wow-dir <path>    Inject target install (default: --wow-dir)
  sync-once --peer-app-data <path>   Inject target app-data (default: derived)
  sync-once --local-sync <path>      Copy staging to this peer directory (offline
                                     peer simulation; default: derived peer-staging)

Exit codes: 0 ok, 1 usage error, 2 not found / not running, 3 sync error.
Errors are printed to stderr as: error[<code>]: <msg>
`;

/** Error carrying a CLI exit code. `includeHelp` appends HELP_TEXT for usage errors. */
export class CliExit extends Error {
  readonly code: number;
  readonly includeHelp: boolean;

  constructor(code: number, message: string, options: { includeHelp?: boolean } = {}) {
    super(message);
    this.name = "CliExit";
    this.code = code;
    this.includeHelp = options.includeHelp ?? false;
  }
}

function usageError(message: string): CliExit {
  return new CliExit(EXIT_USAGE, message, { includeHelp: true });
}

function notFound(message: string): CliExit {
  return new CliExit(EXIT_NOT_FOUND, message);
}

function syncError(message: string): CliExit {
  return new CliExit(EXIT_SYNC_ERROR, message);
}

/** Collapse an unknown error to a single-line message. */
function oneLine(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.replace(/\s+/g, " ").trim();
}

/* ------------------------------------------------------------------ */
/* Argument parsing                                                    */
/* ------------------------------------------------------------------ */

export interface ParsedCliArgs {
  command: string;
  help: boolean;
  json: boolean;
  verbose: boolean;
  wowDir?: string;
  appData?: string;
  config?: string;
  syncthingPath?: string;
  peerWowDir?: string;
  peerAppData?: string;
  localSync?: string;
}

const VALUE_FLAGS = new Map<string, "wowDir" | "appData" | "config" | "syncthingPath" | "peerWowDir" | "peerAppData" | "localSync">(
  [
    ["--wow-dir", "wowDir"],
    ["--app-data", "appData"],
    ["--config", "config"],
    ["--syncthing-path", "syncthingPath"],
    ["--peer-wow-dir", "peerWowDir"],
    ["--peer-app-data", "peerAppData"],
    ["--local-sync", "localSync"],
  ],
);

const GLOBAL_VALUE_KEYS = new Set(["wowDir", "appData", "config", "syncthingPath"]);

/** Parse argv (without `node` / script path). Throws {@link CliExit} code 1 on bad input. */
export function parseCliArgs(argv: readonly string[]): ParsedCliArgs {
  if (argv.includes("--help") || argv.includes("-h") || argv[0] === "help") {
    return { command: "help", help: true, json: false, verbose: false };
  }
  const parsed: ParsedCliArgs = { command: "", help: false, json: false, verbose: false };
  for (let index = 0; index < argv.length; index++) {
    const token = argv[index] as string;
    if (token === "--json") {
      parsed.json = true;
      continue;
    }
    if (token === "--verbose") {
      parsed.verbose = true;
      continue;
    }
    const equals = token.indexOf("=");
    const name = equals === -1 ? token : token.slice(0, equals);
    const inlineValue = equals === -1 ? undefined : token.slice(equals + 1);
    const key = VALUE_FLAGS.get(name);
    if (key !== undefined) {
      let value = inlineValue;
      if (value === undefined) {
        const next = argv[index + 1];
        if (next === undefined) throw usageError(`${name} requires a value`);
        value = next;
        index++;
      }
      if (value === "") throw usageError(`${name} requires a non-empty value`);
      parsed[key] = value;
      continue;
    }
    if (token.startsWith("-")) {
      throw usageError(`unknown flag: ${token}`);
    }
    if (parsed.command !== "") {
      throw usageError(`unexpected argument: ${token}`);
    }
    parsed.command = token;
  }
  if (parsed.command === "") {
    throw usageError("missing command");
  }
  if (!(CLI_COMMANDS as readonly string[]).includes(parsed.command)) {
    throw usageError(`unknown command: ${parsed.command}`);
  }
  // Peer-only flags make no sense on other commands.
  const isSyncOnce = parsed.command === "sync-once";
  for (const key of ["peerWowDir", "peerAppData", "localSync"] as const) {
    if (parsed[key] !== undefined && !isSyncOnce && !GLOBAL_VALUE_KEYS.has(key)) {
      throw usageError(`--${key.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)} is only valid for sync-once`);
    }
  }
  return parsed;
}

/* ------------------------------------------------------------------ */
/* Config file                                                         */
/* ------------------------------------------------------------------ */

export interface RawCliConfig {
  wowDir?: string;
  appData?: string;
  syncthingPath?: string;
  debounceMs?: number;
  settings?: unknown;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function optionalConfigString(input: Record<string, unknown>, field: string): string | undefined {
  const value = input[field];
  if (value === undefined) return undefined;
  if (typeof value !== "string" || value.length === 0) {
    throw new CliExit(EXIT_USAGE, `config.${field} must be a non-empty string`);
  }
  return value;
}

/** Validate parsed JSON text as a CLI config. Throws {@link CliExit} code 1. */
export function parseCliConfig(text: string, source = "config"): RawCliConfig {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text) as unknown;
  } catch (error) {
    throw new CliExit(EXIT_USAGE, `invalid JSON in ${source}: ${oneLine(error)}`);
  }
  if (!isRecord(parsed)) {
    throw new CliExit(EXIT_USAGE, `${source} must be a JSON object`);
  }
  const config: RawCliConfig = {};
  const wowDir = optionalConfigString(parsed, "wowDir");
  if (wowDir !== undefined) config.wowDir = wowDir;
  const appData = optionalConfigString(parsed, "appData");
  if (appData !== undefined) config.appData = appData;
  const syncthingPath = optionalConfigString(parsed, "syncthingPath");
  if (syncthingPath !== undefined) config.syncthingPath = syncthingPath;
  if (parsed["debounceMs"] !== undefined) {
    const debounceMs = parsed["debounceMs"];
    if (typeof debounceMs !== "number" || !Number.isInteger(debounceMs) || debounceMs < 0) {
      throw new CliExit(EXIT_USAGE, "config.debounceMs must be a non-negative integer");
    }
    config.debounceMs = debounceMs;
  }
  if (parsed["settings"] !== undefined) config.settings = parsed["settings"];
  return config;
}

export async function loadCliConfig(path: string): Promise<RawCliConfig> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    throw new CliExit(EXIT_USAGE, `cannot read config file ${path}: ${oneLine(error)}`);
  }
  return parseCliConfig(text, path);
}

export interface EffectiveConfig {
  appData: string;
  wowDir?: string;
  syncthingPath?: string;
  settings: WowSettings;
  json: boolean;
  verbose: boolean;
}

/** Merge CLI flags over the config file over OS defaults. Throws code 1 on bad settings. */
export function resolveEffectiveConfig(
  flags: ParsedCliArgs,
  raw: RawCliConfig | undefined,
  env: Readonly<Record<string, string | undefined>> = process.env,
  platform: NodeJS.Platform = process.platform,
  homedir: string = osHomedir(),
): EffectiveConfig {
  const appData = flags.appData ?? raw?.appData ?? env["SYNC_DOODAD_APP_DATA"] ?? defaultAppDataDir(env, platform, homedir);
  const effective: EffectiveConfig = {
    appData,
    settings: validateSettings({
      ...(isRecord(raw?.settings) ? raw.settings : {}),
      ...(raw?.debounceMs !== undefined ? { debounceMs: raw.debounceMs } : {}),
    }),
    json: flags.json,
    verbose: flags.verbose,
  };
  const wowDir = flags.wowDir ?? raw?.wowDir;
  if (wowDir !== undefined) effective.wowDir = wowDir;
  const syncthingPath = flags.syncthingPath ?? raw?.syncthingPath;
  if (syncthingPath !== undefined) effective.syncthingPath = syncthingPath;
  return effective;
}

/** OS app-data default: `%APPDATA%/SyncDoodad`, `~/Library/Application Support/SyncDoodad`, or `~/.local/share/syncdoodad`. */
export function defaultAppDataDir(
  env: Readonly<Record<string, string | undefined>>,
  platform: NodeJS.Platform = process.platform,
  homedir: string = osHomedir(),
): string {
  if (platform === "win32") {
    const appData = env["APPDATA"];
    const base = appData !== undefined && appData !== "" ? appData : win32.join(homedir, "AppData", "Roaming");
    return win32.join(base, "SyncDoodad");
  }
  if (platform === "darwin") {
    return posix.join(homedir, "Library", "Application Support", "SyncDoodad");
  }
  const xdg = env["XDG_DATA_HOME"];
  return xdg !== undefined && xdg !== "" ? posix.join(xdg, "syncdoodad") : posix.join(homedir, ".local", "share", "syncdoodad");
}

/** Common WoW install roots for auto-discovery (explicit `--wow-dir` always wins). */
export function commonWowRoots(
  env: Readonly<Record<string, string | undefined>>,
  platform: NodeJS.Platform = process.platform,
  homedir: string = osHomedir(),
): string[] {
  const roots: string[] = [];
  const add = (candidate: string | undefined): void => {
    if (candidate !== undefined && candidate !== "" && !roots.includes(candidate)) roots.push(candidate);
  };
  if (platform === "win32") {
    const programFiles = env["ProgramW6432"] ?? env["ProgramFiles"];
    const programFiles86 = env["ProgramFiles(x86)"];
    add(programFiles !== undefined ? win32.join(programFiles, "World of Warcraft") : undefined);
    add(programFiles86 !== undefined ? win32.join(programFiles86, "World of Warcraft") : undefined);
    add(programFiles !== undefined ? win32.join(programFiles, "Battle.net", "World of Warcraft") : undefined);
    const localAppData = env["LOCALAPPDATA"];
    add(localAppData !== undefined ? win32.join(localAppData, "World of Warcraft") : undefined);
  } else if (platform === "darwin") {
    add("/Applications/World of Warcraft");
    add(posix.join(homedir, "Library", "Application Support", "Blizzard", "World of Warcraft"));
  } else {
    add(posix.join(homedir, ".local", "share", "Steam", "steamapps", "common", "World of Warcraft"));
    add(posix.join(homedir, ".wine", "drive_c", "Program Files (x86)", "World of Warcraft"));
    add(posix.join(homedir, "World of Warcraft"));
  }
  return roots;
}

/* ------------------------------------------------------------------ */
/* Syncthing probe                                                     */
/* ------------------------------------------------------------------ */

export interface SyncthingProbe {
  found: boolean;
  path?: string;
  version?: string;
}

export type ExecFileText = (command: string, args: string[]) => Promise<string>;

const defaultExecFileText: ExecFileText = async (command, args) => {
  const { stdout } = await execFileAsync(command, args, { encoding: "utf8" });
  return stdout;
};

async function isFile(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

async function versionOf(binary: string, execFileText: ExecFileText): Promise<string | undefined> {
  try {
    const output = await execFileText(binary, ["--version"]);
    const firstLine = output.split(/\r?\n/).find((line) => line.trim().length > 0);
    return firstLine?.trim();
  } catch {
    return undefined;
  }
}

export async function probeSyncthing(
  binary: string | undefined,
  deps: { env?: Readonly<Record<string, string | undefined>>; execFileText?: ExecFileText } = {},
): Promise<SyncthingProbe> {
  const env = deps.env ?? process.env;
  const exec = deps.execFileText ?? defaultExecFileText;
  if (binary !== undefined && (isAbsolute(binary) || binary.includes(sep) || binary.includes("/"))) {
    if (!(await isFile(binary))) return { found: false };
    const version = await versionOf(binary, exec);
    return version !== undefined ? { found: true, path: binary, version } : { found: true, path: binary };
  }
  const delimiter = process.platform === "win32" ? ";" : ":";
  const names = process.platform === "win32" ? ["syncthing.exe", "syncthing"] : ["syncthing"];
  for (const dir of (env["PATH"] ?? "").split(delimiter)) {
    if (dir === "") continue;
    for (const name of names) {
      const candidate = join(dir, name);
      if (await isFile(candidate)) {
        const version = await versionOf(candidate, exec);
        return version !== undefined ? { found: true, path: candidate, version } : { found: true, path: candidate };
      }
    }
  }
  return { found: false };
}

/* ------------------------------------------------------------------ */
/* Discovery / extract / inject helpers                                */
/* ------------------------------------------------------------------ */

export interface ScannedInstall {
  flavor: string;
  flavorDir: string;
  wtfDir: string;
  addons: DiscoveredAddon[];
}

interface DiscoveryDeps {
  discoverInstalls?: typeof discoverInstalls;
  enumerateAddons?: typeof enumerateAddons;
}

async function scanRoots(roots: readonly string[], deps: DiscoveryDeps): Promise<ScannedInstall[]> {
  const discover = deps.discoverInstalls ?? discoverInstalls;
  const enumerate = deps.enumerateAddons ?? enumerateAddons;
  const scanned: ScannedInstall[] = [];
  for (const root of roots) {
    for (const install of await discover(root)) {
      scanned.push({
        flavor: install.flavor,
        flavorDir: install.flavorDir,
        wtfDir: install.wtfDir,
        addons: await enumerate(install.flavorDir),
      });
    }
  }
  return scanned;
}

async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}

/** Roots to scan for a report command: explicit `--wow-dir` (must exist) or all common roots. */
async function reportRoots(
  effective: EffectiveConfig,
  deps: { env?: Readonly<Record<string, string | undefined>>; platform?: NodeJS.Platform; homedir?: string },
): Promise<string[]> {
  if (effective.wowDir !== undefined) {
    if (!(await isDirectory(effective.wowDir))) {
      throw notFound(`wow directory not found: ${effective.wowDir}`);
    }
    return [effective.wowDir];
  }
  return commonWowRoots(deps.env ?? process.env, deps.platform ?? process.platform, deps.homedir ?? osHomedir());
}

/** Primary install root for a mutating command; throws exit 2 when nothing is found. */
async function resolvePrimaryWowRoot(
  effective: EffectiveConfig,
  deps: DiscoveryDeps & { env?: Readonly<Record<string, string | undefined>>; platform?: NodeJS.Platform; homedir?: string },
): Promise<string> {
  if (effective.wowDir !== undefined) {
    if (!(await isDirectory(effective.wowDir))) {
      throw notFound(`wow directory not found: ${effective.wowDir}`);
    }
    if ((await (deps.discoverInstalls ?? discoverInstalls)(effective.wowDir)).length === 0) {
      throw notFound(`no WoW flavors found under ${effective.wowDir}`);
    }
    return effective.wowDir;
  }
  for (const root of commonWowRoots(deps.env ?? process.env, deps.platform ?? process.platform, deps.homedir ?? osHomedir())) {
    if ((await (deps.discoverInstalls ?? discoverInstalls)(root)).length > 0) return root;
  }
  throw notFound("no WoW install found; pass --wow-dir");
}

async function ensureDir(path: string): Promise<void> {
  await mkdir(path, { recursive: true });
}

function stagingRootFor(appData: string): string {
  return join(appData, "staging", "wow");
}

async function runExtract(
  wowDir: string,
  appData: string,
  effective: EffectiveConfig,
  machineId: string,
): Promise<ExtractReport> {
  const staging = stagingRootFor(appData);
  await ensureDir(staging);
  await ensureDir(appData);
  return extractWow({
    jail: new WowJail({ wowRoot: wowDir, stagingRoot: staging, appDataRoot: appData }),
    installRoot: wowDir,
    settings: effective.settings,
    machineId,
  });
}

async function runInject(
  wowDir: string,
  stagingRoot: string,
  appData: string,
  effective: EffectiveConfig,
  machineId: string,
): Promise<InjectReport> {
  // Snapshot first (rolling .bak), exactly like the supervisor does;
  // a snapshot failure aborts the inject rather than writing unbacked.
  const plugin = new WowPlugin({
    roots: { wowRoot: wowDir, stagingRoot, appDataRoot: appData },
    machineId,
    settings: effective.settings,
  });
  for (const target of await plugin.getInjectTargets()) {
    await snapshotFile(target, 3);
  }
  await ensureDir(stagingRoot);
  await ensureDir(appData);
  return injectWow({
    jail: new WowJail({ wowRoot: wowDir, stagingRoot, appDataRoot: appData }),
    installRoot: wowDir,
    settings: effective.settings,
    machineId,
  });
}

export interface InjectJsonReport {
  command: "inject";
  applied: number;
  dropped: number;
  staleDropped: number;
  merged: number;
  skipped: number;
  conflictsRemoved: number;
  preservedPaths: string[];
  missingTargets: string[];
}

function injectJson(report: InjectReport): InjectJsonReport {
  return {
    command: "inject",
    applied: report.applied,
    dropped: report.staleDropped,
    staleDropped: report.staleDropped,
    merged: report.preservedPaths.length,
    skipped: report.skipped,
    conflictsRemoved: report.conflictsRemoved,
    preservedPaths: report.preservedPaths,
    missingTargets: report.missingTargets,
  };
}

function printInjectHuman(stdout: (text: string) => void, report: InjectReport): void {
  stdout(
    `inject: applied=${report.applied} dropped=${report.staleDropped} merged=${report.preservedPaths.length} skipped=${report.skipped} conflictsRemoved=${report.conflictsRemoved}\n`,
  );
  for (const path of report.preservedPaths) stdout(`preserved ${path}\n`);
  for (const target of report.missingTargets) stdout(`missing-target ${target}\n`);
}

/** Recursively copy a staging tree (files only, overwriting). Returns the number of files copied. */
export async function copyStagingTree(source: string, destination: string): Promise<number> {
  const resolvedSource = resolve(source);
  const resolvedDestination = resolve(destination);
  if (resolvedSource === resolvedDestination) return 0;
  const rel = relative(resolvedSource, resolvedDestination);
  if (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)) {
    throw syncError("--local-sync destination must not be inside the staging source");
  }
  const files: string[] = [];
  const stack = [resolvedSource];
  while (stack.length > 0) {
    const dir = stack.pop() as string;
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch (error) {
      throw syncError(`cannot read staging source ${resolvedSource}: ${oneLine(error)}`);
    }
    for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) stack.push(full);
      else if (entry.isFile()) files.push(full);
    }
  }
  await mkdir(resolvedDestination, { recursive: true });
  for (const file of files) {
    const target = join(resolvedDestination, relative(resolvedSource, file));
    await mkdir(dirname(target), { recursive: true });
    await cp(file, target, { force: true });
  }
  return files.length;
}

/* ------------------------------------------------------------------ */
/* Watch                                                               */
/* ------------------------------------------------------------------ */

export interface WatchContext {
  appData: string;
  staging: string;
  wowDir: string;
  settings: WowSettings;
  syncthingPath?: string;
  syncthingFound: boolean;
  machineId: string;
  verbose: boolean;
  processSource: ProcessSource;
  log: (message: string) => void;
  logError: (message: string) => void;
}

export interface WatchHandle {
  start(): Promise<void>;
  stop(): Promise<void>;
}

function reportWatchdogError(error: unknown, context: WatchdogErrorContext, logError: (message: string) => void): void {
  logError(`error[${EXIT_SYNC_ERROR}]: watchdog ${context.phase} (${context.pluginId}/${context.folderId}): ${oneLine(error)}`);
}

function reportSupervisorError(error: unknown, context: SupervisorErrorContext, logError: (message: string) => void): void {
  const where = context.pluginId !== undefined ? ` (${context.pluginId})` : "";
  logError(`error[${EXIT_SYNC_ERROR}]: supervisor ${context.phase}${where}: ${oneLine(error)}`);
}

async function defaultCreateWatchHandle(context: WatchContext): Promise<WatchHandle> {
  let supervisor: Supervisor | undefined;
  let watchdog: Watchdog | undefined;
  let started = false;
  const startWatchdogOnly = (plugin: WowPlugin, reason: string): void => {
    context.log(`warning: ${reason}; continuing with local staging only`);
    watchdog = new Watchdog({
      plugin,
      processSource: context.processSource,
      pauseFolder: async () => undefined,
      unpauseFolder: async () => undefined,
      exitDebounceMs: context.settings.debounceMs,
      onError: (error, errorContext) => reportWatchdogError(error, errorContext, context.logError),
    });
    watchdog.start();
  };
  return {
    async start(): Promise<void> {
      if (started) return;
      started = true;
      const plugin = new WowPlugin({
        roots: { wowRoot: context.wowDir, stagingRoot: context.staging, appDataRoot: context.appData },
        machineId: context.machineId,
        settings: context.settings,
      });
      if (!context.syncthingFound) {
        startWatchdogOnly(plugin, "syncthing not found");
        return;
      }
      try {
        const syncthing = new SyncthingSupervisor({
          appDataDir: context.appData,
          ...(context.syncthingPath !== undefined ? { binary: context.syncthingPath } : {}),
        });
        supervisor = new Supervisor({
          plugins: [plugin],
          syncthing,
          processSource: context.processSource,
          exitDebounceMs: context.settings.debounceMs,
          onError: (error, errorContext) => reportSupervisorError(error, errorContext, context.logError),
        });
        await supervisor.start();
        try {
          await syncthing.ensureFolder("wow", context.staging, "wow");
        } catch (error) {
          context.logError(`error[${EXIT_SYNC_ERROR}]: syncthing ensureFolder failed: ${oneLine(error)}`);
        }
      } catch (error) {
        supervisor = undefined;
        startWatchdogOnly(plugin, `syncthing failed to start (${oneLine(error)})`);
      }
    },
    async stop(): Promise<void> {
      if (supervisor !== undefined) {
        await supervisor.stop();
        supervisor = undefined;
      }
      if (watchdog !== undefined) {
        watchdog.stop();
        watchdog = undefined;
      }
    },
  };
}

function defaultRegisterSignals(handler: (signal: string) => void): () => void {
  const onSigint = (): void => handler("SIGINT");
  const onSigterm = (): void => handler("SIGTERM");
  process.on("SIGINT", onSigint);
  process.on("SIGTERM", onSigterm);
  return () => {
    process.off("SIGINT", onSigint);
    process.off("SIGTERM", onSigterm);
  };
}

async function runWatch(
  effective: EffectiveConfig,
  deps: CliDeps,
  io: { stdout: (text: string) => void; stderr: (text: string) => void },
): Promise<number> {
  const verbose = (message: string): void => {
    if (effective.verbose) io.stderr(`verbose: ${message}\n`);
  };
  await ensureDir(effective.appData);
  const lock = new SingleInstanceLock(join(effective.appData, "syncdoodad.lock"));
  try {
    await lock.acquire();
  } catch (error) {
    if (error instanceof AlreadyRunningError) throw notFound(error.message);
    throw syncError(`cannot acquire single-instance lock: ${oneLine(error)}`);
  }
  let handle: WatchHandle | undefined;
  let startAttempted = false;
  let unregister: (() => void) | undefined;
  let resolveShutdown: (() => void) | undefined;
  const shutdownRequested = { value: false };
  try {
    const wowDir = await resolvePrimaryWowRoot(effective, deps);
    const machineId = deps.machineId ?? getMachineContext({ env: deps.env ?? process.env }).machineId;
    const probe = deps.probeSyncthing
      ? await deps.probeSyncthing(effective.syncthingPath)
      : await probeSyncthing(effective.syncthingPath, { env: deps.env });
    if (probe.found) {
      verbose(`syncthing found: ${probe.path ?? effective.syncthingPath ?? "syncthing"}${probe.version !== undefined ? ` (${probe.version})` : ""}`);
    }
    const context: WatchContext = {
      appData: effective.appData,
      staging: stagingRootFor(effective.appData),
      wowDir,
      settings: effective.settings,
      ...(effective.syncthingPath !== undefined ? { syncthingPath: effective.syncthingPath } : {}),
      syncthingFound: probe.found,
      machineId,
      verbose: effective.verbose,
      processSource: deps.processSource ?? new SysinfoProcessSource(),
      log: (message: string) => io.stderr(`${message}\n`),
      logError: (message: string) => io.stderr(`${message}\n`),
    };
    handle = deps.createWatchHandle
      ? await deps.createWatchHandle(context)
      : await defaultCreateWatchHandle(context);
    const shutdown = new Promise<void>((resolvePromise) => {
      resolveShutdown = resolvePromise;
    });
    unregister = (deps.registerSignals ?? defaultRegisterSignals)((_signal: string) => {
      if (!shutdownRequested.value) {
        shutdownRequested.value = true;
        resolveShutdown?.();
      }
    });
    io.stdout(`watch: wow=${wowDir} appData=${effective.appData} syncthing=${probe.found ? "found" : "not found"}\n`);
    startAttempted = true;
    await handle.start();
    if (!shutdownRequested.value) await shutdown;
    return EXIT_OK;
  } catch (error) {
    if (error instanceof CliExit) throw error;
    if (startAttempted && handle !== undefined) {
      try {
        await handle.stop();
      } catch {
        // Shutting down anyway; the original error is what matters.
      }
    }
    throw syncError(`watch failed: ${oneLine(error)}`);
  } finally {
    unregister?.();
    if (startAttempted && handle !== undefined && shutdownRequested.value) {
      try {
        await handle.stop();
      } catch {
        // Exit is already decided; release the lock regardless.
      }
    }
    await lock.release();
  }
}

/* ------------------------------------------------------------------ */
/* Command implementations                                             */
/* ------------------------------------------------------------------ */

async function commandDoctor(
  effective: EffectiveConfig,
  deps: CliDeps,
  io: { stdout: (text: string) => void; stderr: (text: string) => void },
): Promise<number> {
  const roots = await reportRoots(effective, deps);
  const scanned = await scanRoots(roots, deps);
  const probe = deps.probeSyncthing
    ? await deps.probeSyncthing(effective.syncthingPath)
    : await probeSyncthing(effective.syncthingPath, { env: deps.env });
  const machine: MachineInfo = getMachineContext({ env: deps.env ?? process.env }).toJSON();
  const machineId = deps.machineId ?? machine.machineId;
  const staging = stagingRootFor(effective.appData);
  const report = {
    command: "doctor" as const,
    version: VERSION,
    node: process.version,
    syncthing: probe,
    appData: effective.appData,
    staging,
    syncthingHome: join(effective.appData, "syncthing"),
    machineId,
    machine,
    wowDir: effective.wowDir ?? undefined,
    roots,
    flavors: scanned.length,
    installs: scanned,
  };
  if (effective.json) {
    io.stdout(`${JSON.stringify(report, null, 2)}\n`);
  } else {
    io.stdout(`syncdoodad ${VERSION}\n`);
    io.stdout(`node ${process.version}\n`);
    io.stdout(
      probe.found
        ? `syncthing: found ${probe.path ?? ""}${probe.version !== undefined ? ` (${probe.version})` : ""}\n`
        : "syncthing: not found\n",
    );
    io.stdout(`appData: ${effective.appData}\n`);
    io.stdout(`staging: ${staging}\n`);
    io.stdout(`syncthingHome: ${join(effective.appData, "syncthing")}\n`);
    io.stdout(`machineId: ${machineId}\n`);
    io.stdout(`flavors: ${scanned.length}\n`);
    for (const install of scanned) {
      io.stdout(`  ${install.flavor} ${install.flavorDir} (${install.addons.length} add-ons)\n`);
      for (const addon of install.addons) io.stdout(`    ${addon.dirName}\n`);
    }
  }
  if (!probe.found) io.stderr("warning: syncthing not found on PATH (watch will run local-staging only)\n");
  return scanned.length > 0 ? EXIT_OK : EXIT_NOT_FOUND;
}

async function commandDetect(
  effective: EffectiveConfig,
  deps: CliDeps,
  io: { stdout: (text: string) => void },
): Promise<number> {
  const roots = await reportRoots(effective, deps);
  const scanned = await scanRoots(roots, deps);
  if (scanned.length === 0) {
    throw notFound("no WoW flavors discovered; pass --wow-dir");
  }
  io.stdout(`${JSON.stringify({ command: "detect", roots, installs: scanned }, null, 2)}\n`);
  return EXIT_OK;
}

async function commandExtract(
  effective: EffectiveConfig,
  deps: CliDeps,
  io: { stdout: (text: string) => void },
): Promise<number> {
  const wowDir = await resolvePrimaryWowRoot(effective, deps);
  const machineId = deps.machineId ?? getMachineContext({ env: deps.env ?? process.env }).machineId;
  const report = await runExtract(wowDir, effective.appData, effective, machineId);
  if (effective.json) {
    io.stdout(
      `${JSON.stringify({ command: "extract", wowDir, appData: effective.appData, staging: stagingRootFor(effective.appData), ...report, stale: 0 }, null, 2)}\n`,
    );
  } else {
    for (const file of report.files) io.stdout(`written ${file.stagedRelativePath} (${file.class})\n`);
    io.stdout(`extract: staged=${report.staged} skipped=${report.skipped} flavors=${report.flavors.join(",") || "(none)"}\n`);
  }
  return EXIT_OK;
}

async function commandInject(
  effective: EffectiveConfig,
  deps: CliDeps,
  io: { stdout: (text: string) => void },
): Promise<number> {
  const wowDir = await resolvePrimaryWowRoot(effective, deps);
  const machineId = deps.machineId ?? getMachineContext({ env: deps.env ?? process.env }).machineId;
  const report = await runInject(wowDir, stagingRootFor(effective.appData), effective.appData, effective, machineId);
  if (effective.json) {
    io.stdout(`${JSON.stringify({ ...injectJson(report), wowDir, appData: effective.appData }, null, 2)}\n`);
  } else {
    printInjectHuman(io.stdout, report);
  }
  return EXIT_OK;
}

async function commandSyncOnce(
  flags: ParsedCliArgs,
  effective: EffectiveConfig,
  deps: CliDeps,
  io: { stdout: (text: string) => void; stderr: (text: string) => void },
): Promise<number> {
  const sourceDir = await resolvePrimaryWowRoot(effective, deps);
  let targetDir = sourceDir;
  if (flags.peerWowDir !== undefined) {
    const peerEffective: EffectiveConfig = { ...effective, wowDir: flags.peerWowDir };
    targetDir = await resolvePrimaryWowRoot(peerEffective, deps);
  }
  const machineId = deps.machineId ?? getMachineContext({ env: deps.env ?? process.env }).machineId;
  const localStaging = stagingRootFor(effective.appData);
  const peerAppData = flags.peerAppData ?? (targetDir === sourceDir ? effective.appData : join(effective.appData, "peer"));
  const peerStaging = flags.localSync ?? (targetDir === sourceDir ? localStaging : join(effective.appData, "peer-staging"));
  if (effective.verbose) io.stderr(`verbose: sync-once source=${sourceDir} target=${targetDir}\n`);
  const extractReport = await runExtract(sourceDir, effective.appData, effective, machineId);
  let localSync: { source: string; destination: string; copied: number } | null = null;
  if (resolve(peerStaging) !== resolve(localStaging)) {
    const copied = await copyStagingTree(localStaging, peerStaging);
    localSync = { source: localStaging, destination: peerStaging, copied };
  }
  const injectReport = await runInject(targetDir, peerStaging, peerAppData, effective, machineId);
  if (effective.json) {
    io.stdout(
      `${JSON.stringify(
        {
          command: "sync-once",
          source: sourceDir,
          target: targetDir,
          extract: extractReport,
          localSync,
          inject: injectJson(injectReport),
        },
        null,
        2,
      )}\n`,
    );
  } else {
    for (const file of extractReport.files) io.stdout(`written ${file.stagedRelativePath} (${file.class})\n`);
    io.stdout(`extract: staged=${extractReport.staged} skipped=${extractReport.skipped}\n`);
    if (localSync !== null) io.stdout(`local-sync: copied=${localSync.copied} -> ${localSync.destination}\n`);
    printInjectHuman(io.stdout, injectReport);
  }
  return EXIT_OK;
}

/* ------------------------------------------------------------------ */
/* Entry point                                                         */
/* ------------------------------------------------------------------ */

export interface CliDeps {
  stdout?: (text: string) => void;
  stderr?: (text: string) => void;
  env?: Readonly<Record<string, string | undefined>>;
  platform?: NodeJS.Platform;
  homedir?: string;
  /** Overrides the machine fingerprint (tests); defaults to MachineContext. */
  machineId?: string;
  probeSyncthing?: (binary: string | undefined) => Promise<SyncthingProbe>;
  discoverInstalls?: typeof discoverInstalls;
  enumerateAddons?: typeof enumerateAddons;
  createWatchHandle?: (context: WatchContext) => Promise<WatchHandle> | WatchHandle;
  registerSignals?: (handler: (signal: string) => void) => () => void;
  processSource?: ProcessSource;
}

/** Run one CLI invocation; returns the process exit code. Never throws for expected failures. */
export async function runCli(argv: readonly string[], deps: CliDeps = {}): Promise<number> {
  const io = {
    stdout: deps.stdout ?? ((text: string) => process.stdout.write(text)),
    stderr: deps.stderr ?? ((text: string) => process.stderr.write(text)),
  };
  try {
    const flags = parseCliArgs(argv);
    if (flags.help) {
      io.stdout(HELP_TEXT);
      return EXIT_OK;
    }
    const raw = flags.config !== undefined ? await loadCliConfig(flags.config) : undefined;
    const effective = resolveEffectiveConfig(flags, raw, deps.env, deps.platform, deps.homedir);
    switch (flags.command) {
      case "doctor":
        return await commandDoctor(effective, deps, io);
      case "detect":
        return await commandDetect(effective, deps, io);
      case "extract":
        return await commandExtract(effective, deps, io);
      case "inject":
        return await commandInject(effective, deps, io);
      case "sync-once":
        return await commandSyncOnce(flags, effective, deps, io);
      case "watch":
        return await runWatch(effective, deps, io);
      default:
        throw usageError(`unknown command: ${flags.command}`);
    }
  } catch (error) {
    if (error instanceof CliExit) {
      io.stderr(`error[${error.code}]: ${oneLine(error.message)}\n`);
      if (error.includeHelp) io.stderr(HELP_TEXT);
      return error.code;
    }
    if (error instanceof AlreadyRunningError) {
      io.stderr(`error[${EXIT_NOT_FOUND}]: ${oneLine(error.message)}\n`);
      return EXIT_NOT_FOUND;
    }
    if (error instanceof InvalidArgumentError) {
      io.stderr(`error[${EXIT_USAGE}]: ${oneLine(error.message)}\n`);
      return EXIT_USAGE;
    }
    io.stderr(`error[${EXIT_SYNC_ERROR}]: ${oneLine(error)}\n`);
    return EXIT_SYNC_ERROR;
  }
}

/** Process entry: `process.exitCode = await main()`. */
export async function main(): Promise<number> {
  try {
    return await runCli(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`error[${EXIT_SYNC_ERROR}]: ${oneLine(error)}\n`);
    return EXIT_SYNC_ERROR;
  }
}

// Re-export for callers that want the install type without reaching
// into plugins/wow directly.
export type { DiscoveredInstall };
