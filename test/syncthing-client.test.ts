import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  normalizeEvent,
  SyncthingClient,
  SyncthingError,
  SyncthingHttpError,
} from "../src/syncthing/index.js";
import { SyncthingStubServer } from "./helpers/syncthing-stub.js";

async function withStub(run: (stub: SyncthingStubServer) => Promise<void>): Promise<void> {
  const stub = await new SyncthingStubServer().start();
  try {
    await run(stub);
  } finally {
    await stub.close();
  }
}

function clientFor(stub: SyncthingStubServer): SyncthingClient {
  return new SyncthingClient({ baseUrl: stub.baseUrl, apiKey: "test-api-key" });
}

describe("SyncthingClient.setFolderPaused", () => {
  it("PATCHes /rest/config/folders/<id> with { id, paused } and the API key", async () => {
    await withStub(async (stub) => {
      await clientFor(stub).setFolderPaused("existing-folder", true);
      const request = stub.lastRequest("PATCH", "/rest/config/folders/");
      assert.equal(request.path, "/rest/config/folders/existing-folder");
      assert.equal(request.headers["x-api-key"], "test-api-key");
      assert.equal(request.headers["content-type"], "application/json");
      assert.deepEqual(JSON.parse(request.body), { id: "existing-folder", paused: true });
      const folders = stub.config["folders"] as Array<Record<string, unknown>>;
      assert.equal(folders[0]?.["paused"], true);
    });
  });

  it("unpauses with paused: false", async () => {
    await withStub(async (stub) => {
      await clientFor(stub).setFolderPaused("existing-folder", false);
      assert.deepEqual(JSON.parse(stub.lastRequest("PATCH", "/rest/config/folders/").body), {
        id: "existing-folder",
        paused: false,
      });
    });
  });

  it("URL-encodes folder ids", async () => {
    await withStub(async (stub) => {
      await assert.rejects(
        clientFor(stub).setFolderPaused("folder/with slash", true),
        SyncthingHttpError,
      );
      assert.equal(stub.lastRequest("PATCH", "/rest/config/folders/").path, "/rest/config/folders/folder%2Fwith%20slash");
    });
  });

  it("surfaces a 404 for an unknown folder as SyncthingHttpError", async () => {
    await withStub(async (stub) => {
      await assert.rejects(clientFor(stub).setFolderPaused("nope", true), (error: unknown) => {
        assert.ok(error instanceof SyncthingHttpError);
        assert.equal(error.status, 404);
        assert.equal(error.method, "PATCH");
        return true;
      });
    });
  });

  it("rejects an empty folder id without issuing a request", async () => {
    await withStub(async (stub) => {
      await assert.rejects(clientFor(stub).setFolderPaused("", true), SyncthingError);
      assert.equal(stub.requests.length, 0);
    });
  });
});

describe("SyncthingClient config/status/events", () => {
  it("getSystemStatus returns the status payload", async () => {
    await withStub(async (stub) => {
      const status = await clientFor(stub).getSystemStatus();
      assert.equal(status.myID, "DEVICEID-ONE");
      assert.equal(status.version, "v1.27.0-test");
      assert.equal(stub.lastRequest("GET", "/rest/system/status").headers["x-api-key"], "test-api-key");
    });
  });

  it("ping reports pong", async () => {
    await withStub(async (stub) => {
      assert.equal(await clientFor(stub).ping(), true);
    });
  });

  it("getConfig returns folders and devices", async () => {
    await withStub(async (stub) => {
      const config = await clientFor(stub).getConfig();
      assert.equal(config.version, 36);
      assert.equal(config.folders[0]?.id, "existing-folder");
      assert.equal(config.devices[0]?.deviceID, "DEVICEID-ONE");
    });
  });

  it("setConfig PUTs the whole config and preserves it server-side", async () => {
    await withStub(async (stub) => {
      const config = await clientFor(stub).getConfig();
      const updated = { ...config, folders: [...config.folders, { id: "new", path: "/data/new" }] };
      await clientFor(stub).setConfig(updated);
      const request = stub.lastRequest("PUT", "/rest/config");
      assert.deepEqual(JSON.parse(request.body), updated);
      assert.equal((stub.config["folders"] as unknown[]).length, 2);
    });
  });

  it("getEvents sends since/timeout and advances nextSince to the max id", async () => {
    await withStub(async (stub) => {
      stub.events = [
        { id: 11, type: "ConfigSaved", time: "2026-12-22T00:00:00Z", data: {} },
        { id: 13, type: "ConfigSaved", time: "2026-12-22T00:00:01Z", data: {} },
      ];
      const result = await clientFor(stub).getEvents(10, 5);
      assert.equal(result.nextSince, 13);
      assert.equal(result.events.length, 2);
      assert.equal(stub.lastRequest("GET", "/rest/events").url, "/rest/events?since=10&timeout=5");
    });
  });

  it("getEvents keeps nextSince when the poll returns nothing", async () => {
    await withStub(async (stub) => {
      const result = await clientFor(stub).getEvents(7, 1);
      assert.deepEqual(result.events, []);
      assert.equal(result.nextSince, 7);
    });
  });

  it("tolerates a trailing slash in baseUrl", async () => {
    await withStub(async (stub) => {
      const client = new SyncthingClient({ baseUrl: `${stub.baseUrl}/`, apiKey: "k" });
      assert.equal(await client.ping(), true);
    });
  });

  it("throws SyncthingHttpError with status on a 500", async () => {
    await withStub(async (stub) => {
      stub.failure = { status: 500 };
      await assert.rejects(clientFor(stub).getSystemStatus(), (error: unknown) => {
        assert.ok(error instanceof SyncthingHttpError);
        assert.ok(error instanceof SyncthingError);
        assert.equal(error.status, 500);
        assert.match(error.responseBody, /stub failure/);
        return true;
      });
    });
  });
});

describe("normalizeEvent", () => {
  it("normalizes FolderCompletion", () => {
    const raw = {
      id: 42,
      time: "2026-12-22T00:00:00Z",
      type: "FolderCompletion",
      data: { folder: "wow-staging", completion: 87.5, state: "idle", needsAttention: false },
    };
    assert.deepEqual(normalizeEvent(raw), {
      type: "FolderCompletion",
      id: 42,
      time: "2026-12-22T00:00:00Z",
      folder: "wow-staging",
      completion: 87.5,
      state: "idle",
      needsAttention: false,
      raw,
    });
  });

  it("normalizes ItemFinished, mapping data.type to kind", () => {
    const raw = {
      id: 43,
      time: "2026-12-22T00:00:01Z",
      type: "ItemFinished",
      data: {
        folder: "wow-staging",
        item: "Auctionator/Auctionator.lua",
        action: "update",
        type: "file",
        modifiedBy: "OTHER-DEVICE",
      },
    };
    assert.deepEqual(normalizeEvent(raw), {
      type: "ItemFinished",
      id: 43,
      time: "2026-12-22T00:00:01Z",
      folder: "wow-staging",
      item: "Auctionator/Auctionator.lua",
      action: "update",
      kind: "file",
      modifiedBy: "OTHER-DEVICE",
      raw,
    });
  });

  it("normalizes ConfigSaved", () => {
    const raw = { id: 44, time: "2026-12-22T00:00:02Z", type: "ConfigSaved", data: {} };
    assert.deepEqual(normalizeEvent(raw), { type: "ConfigSaved", id: 44, time: "2026-12-22T00:00:02Z", raw });
  });

  it("normalizes FolderSummary", () => {
    const raw = {
      id: 45,
      time: "2026-12-22T00:00:03Z",
      type: "FolderSummary",
      data: {
        folder: "wow-staging",
        globalBytes: 1000,
        globalItems: 12,
        localBytes: 900,
        localItems: 11,
        state: "scanning",
        receiveOwnedBytes: 5,
      },
    };
    assert.deepEqual(normalizeEvent(raw), {
      type: "FolderSummary",
      id: 45,
      time: "2026-12-22T00:00:03Z",
      folder: "wow-staging",
      globalBytes: 1000,
      globalItems: 12,
      localBytes: 900,
      localItems: 11,
      state: "scanning",
      raw,
    });
  });

  it("passes unknown event types through with raw intact, never dropped", () => {
    const raw = { id: 46, time: "2026-12-22T00:00:04Z", type: "RemoteDownloadProgress", data: { folder: "x" } };
    assert.deepEqual(normalizeEvent(raw), {
      type: "unknown",
      id: 46,
      time: "2026-12-22T00:00:04Z",
      rawType: "RemoteDownloadProgress",
      raw,
    });
  });

  it("keeps malformed entries as unknown instead of throwing", () => {
    assert.deepEqual(normalizeEvent("not-an-event"), { type: "unknown", id: 0, raw: {} });
    const noType = normalizeEvent({ id: 47, data: {} });
    assert.equal(noType.type, "unknown");
  });

  it("getEvents normalizes a mixed batch in order", async () => {
    await withStub(async (stub) => {
      stub.events = [
        { id: 1, type: "FolderCompletion", data: { folder: "f", completion: 100 } },
        { id: 2, type: "BrandNewThing", data: { whatever: true } },
        { id: 3, type: "ItemFinished", data: { folder: "f", item: "a.lua", action: "update", type: "file" } },
      ];
      const { events, nextSince } = await clientFor(stub).getEvents(0, 1);
      assert.deepEqual(events.map((event) => event.type), ["FolderCompletion", "unknown", "ItemFinished"]);
      assert.equal(nextSince, 3);
    });
  });
});
