/**
 * `config.xml` parsing — first-boot fallback only.
 *
 * The supervisor spawns Syncthing with `--gui-address=127.0.0.1:0`
 * (ephemeral loopback port), so the actual port and the auto-generated
 * API key only exist once Syncthing has written its `config.xml`. This
 * module extracts them (plus the folder/device inventory) exactly once
 * at startup. Runtime state afterwards comes from the `/rest/events`
 * long-poll, never from re-reading this file.
 *
 * Syncthing has no supported XML dependency in this stdlib-only
 * codebase, so parsing is done with targeted regular expressions over
 * the known `<gui>`, `<folder>`, and `<device>` shapes. Anything
 * unexpected raises {@link SyncthingConfigError} instead of guessing.
 */
import { readFile } from "node:fs/promises";

import { SyncthingConfigError } from "./errors.js";

export interface ParsedFolder {
  id: string;
  label?: string;
  path?: string;
}

export interface ParsedSyncthingConfig {
  /** Host part of `<gui><address>` (e.g. `127.0.0.1`). */
  host: string;
  /** Ephemeral GUI/REST port from `<gui><address>`. */
  port: number;
  /** Raw `<gui><address>` value, e.g. `127.0.0.1:2342`. */
  guiAddress: string;
  /** GUI API key from `<gui><apikey>`. Sent as `X-API-Key`. */
  apiKey: string;
  /** `http://<host>:<port>` base URL for the REST client. */
  baseUrl: string;
  folders: ParsedFolder[];
  /** Device ids declared in `<device id="...">` elements. */
  deviceIds: string[];
}

/** Highest valid TCP/UDP port number. */
const MAX_PORT = 65535;

/** Split `host:port` (IPv6 hosts in brackets) and validate the port. */
export function parseGuiAddress(address: string): { host: string; port: number } {
  const trimmed = address.trim();
  const bracketed = /^\[(.+)\]:(\d+)$/.exec(trimmed);
  if (bracketed) {
    return validateHostPort(bracketed[1] ?? "", bracketed[2] ?? "", address);
  }
  const lastColon = trimmed.lastIndexOf(":");
  if (lastColon <= 0 || lastColon === trimmed.length - 1) {
    throw new SyncthingConfigError(
      `config.xml <gui><address> ${JSON.stringify(address)} is not in host:port form`,
    );
  }
  return validateHostPort(
    trimmed.slice(0, lastColon),
    trimmed.slice(lastColon + 1),
    address,
  );
}

function validateHostPort(host: string, portText: string, rawAddress: string): { host: string; port: number } {
  if (host.length === 0) {
    throw new SyncthingConfigError(
      `config.xml <gui><address> ${JSON.stringify(rawAddress)} has an empty host`,
    );
  }
  const port = Number(portText);
  if (!Number.isInteger(port) || port < 1 || port > MAX_PORT) {
    // Port 0 is what we requested (`127.0.0.1:0`); Syncthing must have
    // resolved it to a real port before writing config.xml.
    throw new SyncthingConfigError(
      `config.xml <gui><address> ${JSON.stringify(rawAddress)} has invalid port ${JSON.stringify(portText)}`,
    );
  }
  return { host, port };
}

/** Decode the handful of XML entities that can appear in text/attribute values. */
function decodeXmlEntities(value: string): string {
  return value
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

function parseAttributes(text: string): Map<string, string> {
  const attrs = new Map<string, string>();
  const attrPattern = /([A-Za-z_][\w.-]*)\s*=\s*"([^"]*)"/g;
  let match: RegExpExecArray | null;
  while ((match = attrPattern.exec(text)) !== null) {
    attrs.set(match[1] as string, decodeXmlEntities(match[2] as string));
  }
  return attrs;
}

function extractFolderTags(xml: string): ParsedFolder[] {
  const folders: ParsedFolder[] = [];
  const folderPattern = /<folder\s+([^>]*?)(?:\/>|>)/g;
  let match: RegExpExecArray | null;
  while ((match = folderPattern.exec(xml)) !== null) {
    const attrs = parseAttributes(match[1] as string);
    const id = attrs.get("id");
    if (id === undefined || id.length === 0) continue;
    const folder: ParsedFolder = { id };
    const label = attrs.get("label");
    if (label !== undefined && label.length > 0) folder.label = label;
    const path = attrs.get("path");
    if (path !== undefined && path.length > 0) folder.path = path;
    folders.push(folder);
  }
  return folders;
}

function extractDeviceIds(xml: string): string[] {
  const ids: string[] = [];
  // Top-level device definitions are `<device id="..." name="...">…</device>`;
  // folder children are self-closing `<device id="..."/>` and are skipped.
  const devicePattern = /<device\s+([^>]*?)>/g;
  let match: RegExpExecArray | null;
  while ((match = devicePattern.exec(xml)) !== null) {
    const attrsText = match[1] as string;
    if (attrsText.trimEnd().endsWith("/")) continue;
    const id = parseAttributes(attrsText).get("id");
    if (id !== undefined && id.length > 0) ids.push(id);
  }
  return ids;
}

/**
 * Parse a Syncthing `config.xml` document. Throws
 * {@link SyncthingConfigError} when `<gui>`, `<address>`, or
 * `<apikey>` is missing/empty or the address has no usable port.
 */
export function parseSyncthingConfig(xml: string): ParsedSyncthingConfig {
  if (typeof xml !== "string" || xml.trim().length === 0) {
    throw new SyncthingConfigError("config.xml is empty");
  }
  const guiMatch = /<gui(\s[^>]*)?>([\s\S]*?)<\/gui>/.exec(xml);
  if (guiMatch === null) {
    throw new SyncthingConfigError("config.xml has no <gui> section");
  }
  // Real Syncthing writes address/apikey as attributes on <gui>; some
  // writers use child elements instead. Accept either form.
  const guiAttrs = parseAttributes(guiMatch[1] ?? "");
  const guiBody = guiMatch[2] as string;
  const address =
    /<address>([\s\S]*?)<\/address>/.exec(guiBody)?.[1]?.trim() ?? guiAttrs.get("address") ?? "";
  if (address.length === 0) {
    throw new SyncthingConfigError("config.xml <gui> has no <address>");
  }
  const apiKey =
    decodeXmlEntities(/<apikey>([\s\S]*?)<\/apikey>/.exec(guiBody)?.[1]?.trim() ?? "") ||
    (guiAttrs.get("apikey") ?? "");
  if (apiKey.length === 0) {
    throw new SyncthingConfigError("config.xml <gui> has no <apikey>");
  }
  const { host, port } = parseGuiAddress(address);
  return {
    host,
    port,
    guiAddress: address,
    apiKey,
    baseUrl: `http://${host}:${port}`,
    folders: extractFolderTags(xml),
    deviceIds: extractDeviceIds(xml),
  };
}

/** Read and parse `<home>/config.xml` (or any path) from disk. */
export async function readSyncthingConfigFile(path: string): Promise<ParsedSyncthingConfig> {
  let xml: string;
  try {
    xml = await readFile(path, "utf8");
  } catch (cause) {
    throw new SyncthingConfigError(`Failed to read Syncthing config at ${path}`, { cause });
  }
  return parseSyncthingConfig(xml);
}
