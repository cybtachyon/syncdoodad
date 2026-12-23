/**
 * Host fingerprint for machine-specific sync decisions.
 *
 * `machineId` is the first 16 hex chars of the SHA-256 of
 * `hostname|platform|arch|SYNC_DOODAD_MACHINE_ID`, except that a
 * non-empty `SYNC_DOODAD_MACHINE_ID` wins verbatim (tests, and
 * devices sharing one host, can force distinct ids). Display
 * characteristics come from `SYNC_DOODAD_MONITORS`,
 * `SYNC_DOODAD_RESOLUTION`, and `SYNC_DOODAD_UI_SCALE` when valid,
 * with platform fallbacks otherwise. Construction never throws:
 * malformed env values fall back silently.
 */
import { createHash } from "node:crypto";
import { hostname as osHostname } from "node:os";

export interface MachineContextDeps {
  env?: Readonly<Record<string, string | undefined>>;
  hostname?: () => string;
  platform?: () => NodeJS.Platform;
  arch?: () => NodeJS.Architecture;
}

export interface PrimaryResolution {
  width: number;
  height: number;
}

export interface MachineInfo {
  machineId: string;
  monitorCount: number;
  primaryResolution: PrimaryResolution;
  uiScale: number;
}

const FALLBACK_MONITORS = 1;
const FALLBACK_RESOLUTION: PrimaryResolution = { width: 1920, height: 1080 };
const FALLBACK_UI_SCALE = 1;
/** Hex chars of the SHA-256 digest used as `machineId`. */
export const MACHINE_ID_HEX_LENGTH = 16;

function safeCall<T>(fn: () => T, fallback: T): T {
  try {
    return fn();
  } catch {
    return fallback;
  }
}

function parsePositiveInt(raw: string | undefined, fallback: number): number {
  if (raw === undefined) return fallback;
  const value = Number(raw.trim());
  return Number.isInteger(value) && value > 0 ? value : fallback;
}

function parseResolution(raw: string | undefined): PrimaryResolution {
  if (raw === undefined) return { ...FALLBACK_RESOLUTION };
  const match = /^(\d+)\s*[xX]\s*(\d+)$/.exec(raw.trim());
  if (match === null) return { ...FALLBACK_RESOLUTION };
  const width = Number(match[1]);
  const height = Number(match[2]);
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
    return { ...FALLBACK_RESOLUTION };
  }
  return { width, height };
}

function parseUiScale(raw: string | undefined): number {
  if (raw === undefined) return FALLBACK_UI_SCALE;
  const value = Number(raw.trim());
  return Number.isFinite(value) && value > 0 ? value : FALLBACK_UI_SCALE;
}

export class MachineContext implements MachineInfo {
  readonly machineId: string;
  readonly monitorCount: number;
  readonly primaryResolution: PrimaryResolution;
  readonly uiScale: number;

  constructor(deps: MachineContextDeps = {}) {
    const env = deps.env ?? process.env;
    const override = env.SYNC_DOODAD_MACHINE_ID?.trim();
    if (override !== undefined && override !== "") {
      this.machineId = override;
    } else {
      const material = [
        safeCall(deps.hostname ?? osHostname, "unknown"),
        safeCall(deps.platform ?? (() => process.platform), "unknown"),
        safeCall(deps.arch ?? (() => process.arch), "unknown"),
        env.SYNC_DOODAD_MACHINE_ID ?? "",
      ].join("|");
      this.machineId = createHash("sha256")
        .update(material, "utf8")
        .digest("hex")
        .slice(0, MACHINE_ID_HEX_LENGTH);
    }
    this.monitorCount = parsePositiveInt(env.SYNC_DOODAD_MONITORS, FALLBACK_MONITORS);
    this.primaryResolution = parseResolution(env.SYNC_DOODAD_RESOLUTION);
    this.uiScale = parseUiScale(env.SYNC_DOODAD_UI_SCALE);
  }

  toJSON(): MachineInfo {
    return {
      machineId: this.machineId,
      monitorCount: this.monitorCount,
      primaryResolution: { ...this.primaryResolution },
      uiScale: this.uiScale,
    };
  }
}

/** Build a {@link MachineContext} from the given (or real) environment. */
export function getMachineContext(deps: MachineContextDeps = {}): MachineContext {
  return new MachineContext(deps);
}
