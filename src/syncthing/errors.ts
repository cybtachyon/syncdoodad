/**
 * Syncthing-specific error classes. All extend {@link SyncDoodadError}
 * so callers can branch on the stable `code` without matching on
 * message text.
 */
import { SyncDoodadError } from "../core/errors.js";

/** Cap stored response bodies so a hostile/huge error page cannot
 * bloat logs and error objects. */
const MAX_RESPONSE_BODY_CHARS = 500;

/** A Syncthing REST call failed for a non-HTTP reason (network, bad shape). */
export class SyncthingError extends SyncDoodadError {
  constructor(message: string, options?: { cause?: unknown }) {
    super("ERR_SYNCTHING", message, options);
  }
}

/** Syncthing answered with a non-2xx HTTP status. */
export class SyncthingHttpError extends SyncthingError {
  readonly status: number;
  readonly method: string;
  readonly url: string;
  /** Response body (truncated), when the server sent one. */
  readonly responseBody: string;

  constructor(status: number, method: string, url: string, responseBody = "") {
    super(`Syncthing ${method} ${url} failed with HTTP ${status}`);
    this.name = "SyncthingHttpError";
    this.status = status;
    this.method = method;
    this.url = url;
    this.responseBody = responseBody.slice(0, MAX_RESPONSE_BODY_CHARS);
  }
}

/** `config.xml` was missing, unreadable, or did not yield a usable GUI address / API key. */
export class SyncthingConfigError extends SyncDoodadError {
  constructor(message: string, options?: { cause?: unknown }) {
    super("ERR_SYNCTHING_CONFIG", message, options);
  }
}
