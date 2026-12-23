/**
 * In-process `node:http` stub implementing exactly the Syncthing REST
 * surface the client/supervisor use. No real Syncthing binary is ever
 * involved. Requests are recorded so tests can assert method, path,
 * headers, and JSON body shapes.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";

export interface RecordedRequest {
  method: string;
  /** Full request target including query string. */
  url: string;
  /** Path without query string. */
  path: string;
  headers: Record<string, string | string[] | undefined>;
  /** Raw request body text ("" when empty). */
  body: string;
}

export function defaultStubConfig(): Record<string, unknown> {
  return {
    version: 36,
    folders: [
      {
        id: "existing-folder",
        label: "Existing",
        path: "/data/existing",
        type: "sendreceive",
        paused: false,
        devices: [],
      },
    ],
    devices: [{ deviceID: "DEVICEID-ONE", name: "Test Device", addresses: ["dynamic"] }],
    gui: { address: "127.0.0.1:0", tls: false },
    options: { listenAddress: "[::]:22000" },
  };
}

export class SyncthingStubServer {
  readonly requests: RecordedRequest[] = [];
  config: Record<string, unknown> = defaultStubConfig();
  events: unknown[] = [];
  status: Record<string, unknown> = {
    myID: "DEVICEID-ONE",
    version: "v1.27.0-test",
    uptime: 42,
    tlsEnabled: false,
  };
  /** When set, every request matching `pathPrefix` gets this status. */
  failure: { status: number; pathPrefix?: string } | undefined;

  private server: Server | undefined;
  private baseUrlValue = "";

  get baseUrl(): string {
    return this.baseUrlValue;
  }

  get port(): number {
    const address = this.server?.address();
    if (typeof address !== "object" || address === null) {
      throw new Error("SyncthingStubServer is not listening");
    }
    return address.port;
  }

  async start(): Promise<SyncthingStubServer> {
    this.server = createServer((req, res) => {
      void this.handle(req, res);
    });
    await new Promise<void>((resolvePromise, rejectPromise) => {
      this.server?.once("error", rejectPromise);
      this.server?.listen(0, "127.0.0.1", () => resolvePromise());
    });
    this.baseUrlValue = `http://127.0.0.1:${this.port}`;
    return this;
  }

  async close(): Promise<void> {
    const server = this.server;
    this.server = undefined;
    if (server === undefined) return;
    await new Promise<void>((resolvePromise, rejectPromise) => {
      server.close((error) => (error ? rejectPromise(error) : resolvePromise()));
      server.closeAllConnections();
    });
  }

  requestsFor(method: string, pathPrefix: string): RecordedRequest[] {
    return this.requests.filter(
      (request) => request.method === method && request.path.startsWith(pathPrefix),
    );
  }

  lastRequest(method: string, pathPrefix: string): RecordedRequest {
    const matches = this.requestsFor(method, pathPrefix);
    const last = matches[matches.length - 1];
    if (last === undefined) {
      throw new Error(`No recorded ${method} ${pathPrefix} request`);
    }
    return last;
  }

  private sendJson(res: ServerResponse, status: number, body: unknown): void {
    const text = JSON.stringify(body);
    res.writeHead(status, { "Content-Type": "application/json" });
    res.end(text);
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const chunks: Buffer[] = [];
    for await (const chunk of req) {
      chunks.push(Buffer.from(chunk as Buffer));
    }
    const body = Buffer.concat(chunks).toString("utf8");
    const url = new URL(req.url ?? "/", "http://stub.invalid");
    const recorded: RecordedRequest = {
      method: req.method ?? "GET",
      url: req.url ?? "/",
      path: url.pathname,
      headers: req.headers,
      body,
    };
    this.requests.push(recorded);

    if (
      this.failure !== undefined &&
      (this.failure.pathPrefix === undefined || url.pathname.startsWith(this.failure.pathPrefix))
    ) {
      this.sendJson(res, this.failure.status, { error: "stub failure" });
      return;
    }

    if (recorded.method === "GET" && url.pathname === "/rest/system/status") {
      this.sendJson(res, 200, this.status);
      return;
    }
    if (recorded.method === "GET" && url.pathname === "/rest/system/ping") {
      this.sendJson(res, 200, { pong: true });
      return;
    }
    if (recorded.method === "GET" && url.pathname === "/rest/config") {
      this.sendJson(res, 200, this.config);
      return;
    }
    if (recorded.method === "PUT" && url.pathname === "/rest/config") {
      this.config = JSON.parse(body) as Record<string, unknown>;
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end("{}");
      return;
    }
    const folderPatch = /^\/rest\/config\/folders\/(.+)$/.exec(url.pathname);
    if (recorded.method === "PATCH" && folderPatch !== null) {
      const folderId = decodeURIComponent(folderPatch[1] as string);
      const folders = this.config["folders"] as Array<Record<string, unknown>> | undefined;
      const folder = folders?.find((entry) => entry["id"] === folderId);
      if (folder === undefined) {
        this.sendJson(res, 404, { error: "folder not found" });
        return;
      }
      const patch = JSON.parse(body) as Record<string, unknown>;
      Object.assign(folder, patch);
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end("{}");
      return;
    }
    if (recorded.method === "GET" && url.pathname === "/rest/events") {
      this.sendJson(res, 200, this.events);
      return;
    }
    this.sendJson(res, 404, { error: "not found" });
  }
}
