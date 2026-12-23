import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import {
  parseGuiAddress,
  parseSyncthingConfig,
  readSyncthingConfigFile,
  SyncthingConfigError,
} from "../src/syncthing/index.js";

const REALISTIC_CONFIG = `<?xml version="1.0" encoding="utf-8"?>
<configuration version="36">
    <folder id="wow-staging" label="WoW &amp; Staging" path="/home/user/.local/share/syncdoodad/staging/wow" type="sendreceive" rescanIntervalS="3600">
        <device id="DEVICEID-ONE"/>
        <device id="DEVICEID-TWO"/>
    </folder>
    <folder id="default" label="Default Folder" path="/home/user/Sync" type="sendreceive">
        <device id="DEVICEID-ONE"/>
    </folder>
    <device id="DEVICEID-ONE" name="Desktop" addresses="dynamic">
        <emailed/>
    </device>
    <device id="DEVICEID-TWO" name="Laptop" addresses="dynamic">
        <emailed/>
    </device>
    <gui enabled="true" tls="false" address="127.0.0.1:43817" apikey="AbCdEfGhIjKlMnOpQrStUvWxYz0123456789">
        <user>syncdoodad</user>
    </gui>
    <options listenAddress="[::]:22000"/>
</configuration>
`;

describe("parseSyncthingConfig", () => {
  it("extracts the ephemeral port, apikey, base URL, folders, and devices", () => {
    const parsed = parseSyncthingConfig(REALISTIC_CONFIG);
    assert.equal(parsed.host, "127.0.0.1");
    assert.equal(parsed.port, 43817);
    assert.equal(parsed.guiAddress, "127.0.0.1:43817");
    assert.equal(parsed.apiKey, "AbCdEfGhIjKlMnOpQrStUvWxYz0123456789");
    assert.equal(parsed.baseUrl, "http://127.0.0.1:43817");
    assert.deepEqual(parsed.folders, [
      {
        id: "wow-staging",
        label: "WoW & Staging",
        path: "/home/user/.local/share/syncdoodad/staging/wow",
      },
      { id: "default", label: "Default Folder", path: "/home/user/Sync" },
    ]);
    // Only top-level <device> definitions; self-closing folder
    // children (<device id="..."/>) are not definitions.
    assert.deepEqual(parsed.deviceIds, ["DEVICEID-ONE", "DEVICEID-TWO"]);
  });

  it("handles self-closing folder elements and missing optional attributes", () => {
    const parsed = parseSyncthingConfig(
      `<configuration><gui address="127.0.0.1:1234" apikey="k"><address>127.0.0.1:1234</address><apikey>k</apikey></gui><folder id="bare" path="/x"/></configuration>`,
    );
    assert.equal(parsed.port, 1234);
    assert.deepEqual(parsed.folders, [{ id: "bare", path: "/x" }]);
  });

  it("rejects a missing <gui> section", () => {
    assert.throws(() => parseSyncthingConfig("<configuration/>"), SyncthingConfigError);
  });

  it("rejects a missing or empty <apikey>", () => {
    assert.throws(
      () => parseSyncthingConfig("<configuration><gui><address>127.0.0.1:1234</address></gui></configuration>"),
      SyncthingConfigError,
    );
    assert.throws(
      () => parseSyncthingConfig("<configuration><gui><address>127.0.0.1:1234</address><apikey>  </apikey></gui></configuration>"),
      SyncthingConfigError,
    );
  });

  it("rejects an address without a usable port (including the unbound 0)", () => {
    assert.throws(
      () => parseSyncthingConfig("<configuration><gui><address>127.0.0.1:0</address><apikey>k</apikey></gui></configuration>"),
      SyncthingConfigError,
    );
    assert.throws(
      () => parseSyncthingConfig("<configuration><gui><address>127.0.0.1</address><apikey>k</apikey></gui></configuration>"),
      SyncthingConfigError,
    );
    assert.throws(() => parseSyncthingConfig(""), SyncthingConfigError);
  });

  it("readSyncthingConfigFile reads and parses from disk", async () => {
    const dir = await mkdtemp(join(tmpdir(), "syncdoodad-config-"));
    const path = join(dir, "config.xml");
    await writeFile(path, REALISTIC_CONFIG, "utf8");
    const parsed = await readSyncthingConfigFile(path);
    assert.equal(parsed.port, 43817);
    assert.equal(parsed.apiKey, "AbCdEfGhIjKlMnOpQrStUvWxYz0123456789");
  });

  it("readSyncthingConfigFile wraps a missing file as SyncthingConfigError", async () => {
    await assert.rejects(readSyncthingConfigFile(join(tmpdir(), "no-such-config-xyz.xml")), SyncthingConfigError);
  });
});

describe("parseGuiAddress", () => {
  it("parses IPv4 and bracketed IPv6 addresses", () => {
    assert.deepEqual(parseGuiAddress("127.0.0.1:2342"), { host: "127.0.0.1", port: 2342 });
    assert.deepEqual(parseGuiAddress("[::1]:1234"), { host: "::1", port: 1234 });
  });

  it("rejects out-of-range and non-numeric ports", () => {
    assert.throws(() => parseGuiAddress("127.0.0.1:99999"), SyncthingConfigError);
    assert.throws(() => parseGuiAddress("127.0.0.1:abc"), SyncthingConfigError);
    assert.throws(() => parseGuiAddress(":1234"), SyncthingConfigError);
  });
});
