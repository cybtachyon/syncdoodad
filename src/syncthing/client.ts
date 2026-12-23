/**
 * Syncthing REST client over an injectable `fetch`.
 *
 * All calls target the loopback GUI/REST endpoint discovered from
 * `config.xml` at startup (see `config-parse.ts`) and authenticate
 * with the `X-API-Key` header. Runtime state comes from the
 * `/rest/events` long-poll — this client never reads `config.xml`.
 *
 * Non-2xx responses raise {@link SyncthingHttpError} (status
 * included); transport failures and malformed payloads raise
 * {@link SyncthingError}. Events are normalized by
 * {@link normalizeEvent}; unrecognized event types are preserved as
 * `{ type: "unknown", raw }` rather than dropped.
 */
import { SyncthingError, SyncthingHttpError } from "./errors.js";

export interface SyncthingFolder {
  id: string;
  label?: string;
  path?: string;
  type?: string;
  paused?: boolean;
  devices?: Array<{ id: string }>;
  [key: string]: unknown;
}

export interface SyncthingDevice {
  deviceID: string;
  [key: string]: unknown;
}

export interface SyncthingConfig {
  version: number;
  folders: SyncthingFolder[];
  devices: SyncthingDevice[];
  [key: string]: unknown;
}

export interface SyncthingSystemStatus {
  myID?: string;
  version?: string;
  uptime?: number;
  tlsEnabled?: boolean;
  [key: string]: unknown;
}

/** Default `getEvents` long-poll timeout when a caller does not say.
 * The supervisor's event loop overrides this with a shorter value. */
export const DEFAULT_EVENTS_TIMEOUT_SEC = 30;

export interface SyncthingClientOptions {
  /** `http://127.0.0.1:<port>` — trailing slash is tolerated. */
  baseUrl: string;
  apiKey: string;
  /** Injectable for tests; defaults to the global `fetch`. */
  fetchImpl?: typeof fetch;
}

export interface GetEventsResult {
  /** Normalized events, in the order Syncthing returned them. */
  events: SyncEvent[];
  /** Highest event id seen (or `since` when empty) — pass back as `since`. */
  nextSince: number;
}

/** Raw event object as returned by `/rest/events`, kept verbatim. */
export type RawSyncthingEvent = Record<string, unknown>;

export type SyncEvent =
  | {
      type: "FolderCompletion";
      id: number;
      time?: string;
      folder: string;
      completion: number;
      state?: string;
      needsAttention?: boolean;
      raw: RawSyncthingEvent;
    }
  | {
      type: "ItemFinished";
      id: number;
      time?: string;
      folder: string;
      item: string;
      action: string;
      kind?: string;
      modifiedBy?: string;
      raw: RawSyncthingEvent;
    }
  | {
      type: "ConfigSaved";
      id: number;
      time?: string;
      raw: RawSyncthingEvent;
    }
  | {
      type: "FolderSummary";
      id: number;
      time?: string;
      folder: string;
      globalBytes?: number;
      globalItems?: number;
      localBytes?: number;
      localItems?: number;
      state?: string;
      raw: RawSyncthingEvent;
    }
  | {
      /** Event type this client does not recognize; `raw` is untouched. */
      type: "unknown";
      id: number;
      time?: string;
      rawType?: string;
      raw: RawSyncthingEvent;
    };

function asRecord(value: unknown): RawSyncthingEvent | undefined {
  if (typeof value === "object" && value !== null && !Array.isArray(value)) {
    return value as RawSyncthingEvent;
  }
  return undefined;
}

function asString(record: RawSyncthingEvent | undefined, key: string): string | undefined {
  const value = record?.[key];
  return typeof value === "string" ? value : undefined;
}

function asNumber(record: RawSyncthingEvent | undefined, key: string): number | undefined {
  const value = record?.[key];
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function asBoolean(record: RawSyncthingEvent | undefined, key: string): boolean | undefined {
  const value = record?.[key];
  return typeof value === "boolean" ? value : undefined;
}

/**
 * Normalize one raw `/rest/events` entry into a {@link SyncEvent}.
 * Unknown or malformed entries become `{ type: "unknown", raw }` —
 * they are never dropped silently.
 */
export function normalizeEvent(raw: unknown): SyncEvent {
  const event = asRecord(raw);
  if (event === undefined) {
    return { type: "unknown", id: 0, raw: {} };
  }
  const id = asNumber(event, "id") ?? 0;
  const time = asString(event, "time");
  const data = asRecord(event["data"]);
  switch (event["type"]) {
    case "FolderCompletion": {
      const normalized: Extract<SyncEvent, { type: "FolderCompletion" }> = {
        type: "FolderCompletion",
        id,
        folder: asString(data, "folder") ?? "",
        completion: asNumber(data, "completion") ?? 0,
        raw: event,
      };
      if (time !== undefined) normalized.time = time;
      const state = asString(data, "state");
      if (state !== undefined) normalized.state = state;
      const needsAttention = asBoolean(data, "needsAttention");
      if (needsAttention !== undefined) normalized.needsAttention = needsAttention;
      return normalized;
    }
    case "ItemFinished": {
      const normalized: Extract<SyncEvent, { type: "ItemFinished" }> = {
        type: "ItemFinished",
        id,
        folder: asString(data, "folder") ?? "",
        item: asString(data, "item") ?? "",
        action: asString(data, "action") ?? "",
        raw: event,
      };
      if (time !== undefined) normalized.time = time;
      const kind = asString(data, "type");
      if (kind !== undefined) normalized.kind = kind;
      const modifiedBy = asString(data, "modifiedBy");
      if (modifiedBy !== undefined) normalized.modifiedBy = modifiedBy;
      return normalized;
    }
    case "ConfigSaved": {
      const normalized: Extract<SyncEvent, { type: "ConfigSaved" }> = {
        type: "ConfigSaved",
        id,
        raw: event,
      };
      if (time !== undefined) normalized.time = time;
      return normalized;
    }
    case "FolderSummary": {
      const normalized: Extract<SyncEvent, { type: "FolderSummary" }> = {
        type: "FolderSummary",
        id,
        folder: asString(data, "folder") ?? "",
        raw: event,
      };
      if (time !== undefined) normalized.time = time;
      for (const key of ["globalBytes", "globalItems", "localBytes", "localItems"] as const) {
        const value = asNumber(data, key);
        if (value !== undefined) normalized[key] = value;
      }
      const state = asString(data, "state");
      if (state !== undefined) normalized.state = state;
      return normalized;
    }
    default: {
      const unknown: Extract<SyncEvent, { type: "unknown" }> = {
        type: "unknown",
        id,
        raw: event,
      };
      if (time !== undefined) unknown.time = time;
      const rawType = asString(event, "type");
      if (rawType !== undefined) unknown.rawType = rawType;
      return unknown;
    }
  }
}

/** Normalize a `/rest/events` response array, preserving order. */
export function normalizeEvents(raw: unknown[]): SyncEvent[] {
  return raw.map((entry) => normalizeEvent(entry));
}

export class SyncthingClient {
  readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly fetchImpl: typeof fetch;

  constructor(options: SyncthingClientOptions) {
    if (typeof options.baseUrl !== "string" || options.baseUrl.length === 0) {
      throw new SyncthingError("SyncthingClient requires a non-empty baseUrl");
    }
    if (typeof options.apiKey !== "string" || options.apiKey.length === 0) {
      throw new SyncthingError("SyncthingClient requires a non-empty apiKey");
    }
    this.baseUrl = options.baseUrl.replace(/\/+$/, "");
    this.apiKey = options.apiKey;
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch;
  }

  private async request<T>(
    method: string,
    path: string,
    options: { body?: unknown; query?: Record<string, string | number>; signal?: AbortSignal } = {},
  ): Promise<T> {
    const url = new URL(`${this.baseUrl}${path}`);
    if (options.query !== undefined) {
      for (const [key, value] of Object.entries(options.query)) {
        url.searchParams.set(key, String(value));
      }
    }
    const headers: Record<string, string> = {
      "X-API-Key": this.apiKey,
      Accept: "application/json",
    };
    const init: RequestInit = { method, headers };
    if (options.body !== undefined) {
      headers["Content-Type"] = "application/json";
      init.body = JSON.stringify(options.body);
    }
    if (options.signal !== undefined) {
      init.signal = options.signal;
    }
    let response: Response;
    try {
      response = await this.fetchImpl(url.toString(), init);
    } catch (cause) {
      throw new SyncthingError(`Syncthing ${method} ${url} request failed`, { cause });
    }
    const text = await response.text();
    if (!response.ok) {
      throw new SyncthingHttpError(response.status, method, url.toString(), text);
    }
    if (text.trim().length === 0) {
      return undefined as T;
    }
    try {
      return JSON.parse(text) as T;
    } catch (cause) {
      throw new SyncthingError(`Syncthing ${method} ${url} returned invalid JSON`, { cause });
    }
  }

  /** `GET /rest/system/status` — liveness/version probe for health checks. */
  async getSystemStatus(): Promise<SyncthingSystemStatus> {
    const status = await this.request<unknown>("GET", "/rest/system/status");
    if (asRecord(status) === undefined) {
      throw new SyncthingError("Syncthing /rest/system/status did not return an object");
    }
    return status as SyncthingSystemStatus;
  }

  /** `GET /rest/system/ping` — returns `true` when the server answers `{"pong": true}`. */
  async ping(): Promise<boolean> {
    const body = await this.request<unknown>("GET", "/rest/system/ping");
    return asRecord(body)?.["pong"] === true;
  }

  /** `GET /rest/config` — full Syncthing configuration. */
  async getConfig(): Promise<SyncthingConfig> {
    const config = await this.request<unknown>("GET", "/rest/config");
    const record = asRecord(config);
    if (
      record === undefined ||
      !Array.isArray(record["folders"]) ||
      !Array.isArray(record["devices"])
    ) {
      throw new SyncthingError("Syncthing /rest/config did not return folders/devices arrays");
    }
    return config as SyncthingConfig;
  }

  /** `PUT /rest/config` — replace the whole configuration (read-modify-write callers only). */
  async setConfig(config: SyncthingConfig): Promise<void> {
    await this.request<unknown>("PUT", "/rest/config", { body: config });
  }

  /**
   * `PATCH /rest/config/folders/<id>` with `{"id", "paused"}` — pause
   * or unpause one folder. Used on game launch (pause) and after
   * `extract()` on game exit (unpause).
   */
  async setFolderPaused(folderId: string, paused: boolean): Promise<void> {
    if (typeof folderId !== "string" || folderId.length === 0) {
      throw new SyncthingError("setFolderPaused requires a non-empty folderId");
    }
    await this.request<unknown>("PATCH", `/rest/config/folders/${encodeURIComponent(folderId)}`, {
      body: { id: folderId, paused },
    });
  }

  /**
   * `GET /rest/events?since=<id>&timeout=<seconds>` — long-poll for
   * events after `since`. Returns normalized events plus the
   * `nextSince` to pass on the next poll.
   */
  async getEvents(
    since = 0,
    timeout = DEFAULT_EVENTS_TIMEOUT_SEC,
    options: { signal?: AbortSignal } = {},
  ): Promise<GetEventsResult> {
    if (!Number.isInteger(since) || since < 0) {
      throw new SyncthingError("getEvents requires a non-negative integer `since`");
    }
    if (!Number.isFinite(timeout) || timeout < 0) {
      throw new SyncthingError("getEvents requires a non-negative `timeout`");
    }
    const raw = await this.request<unknown>("GET", "/rest/events", {
      query: { since, timeout },
      signal: options.signal,
    });
    if (!Array.isArray(raw)) {
      throw new SyncthingError("Syncthing /rest/events did not return an array");
    }
    const events = normalizeEvents(raw);
    let nextSince = since;
    for (const event of events) {
      if (event.id > nextSince) nextSince = event.id;
    }
    return { events, nextSince };
  }
}
