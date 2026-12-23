import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { describe, it } from "node:test";

import { MachineContext } from "../src/core/machine.js";

const fixed = {
  hostname: () => "DESKTOP-1",
  platform: () => "win32" as const,
  arch: () => "x64" as const,
};

describe("MachineContext", () => {
  it("derives a deterministic 16-hex-char machineId from host facts", () => {
    const a = new MachineContext({ env: {}, ...fixed });
    const b = new MachineContext({ env: {}, ...fixed });
    assert.equal(a.machineId, b.machineId);
    assert.match(a.machineId, /^[0-9a-f]{16}$/);
    const expected = createHash("sha256")
      .update("DESKTOP-1|win32|x64|", "utf8")
      .digest("hex")
      .slice(0, 16);
    assert.equal(a.machineId, expected);
  });

  it("changes machineId when host facts change", () => {
    const a = new MachineContext({ env: {}, ...fixed });
    const c = new MachineContext({ env: {}, ...fixed, hostname: () => "OTHER" });
    assert.notEqual(a.machineId, c.machineId);
  });

  it("SYNC_DOODAD_MACHINE_ID wins verbatim over the hash", () => {
    const ctx = new MachineContext({
      env: { SYNC_DOODAD_MACHINE_ID: "test-machine-42" },
      ...fixed,
    });
    assert.equal(ctx.machineId, "test-machine-42");
  });

  it("treats a blank SYNC_DOODAD_MACHINE_ID as unset", () => {
    const ctx = new MachineContext({ env: { SYNC_DOODAD_MACHINE_ID: "   " }, ...fixed });
    assert.match(ctx.machineId, /^[0-9a-f]{16}$/);
  });

  it("reads monitor count, resolution, and uiScale from env", () => {
    const ctx = new MachineContext({
      env: {
        SYNC_DOODAD_MONITORS: "3",
        SYNC_DOODAD_RESOLUTION: "2560x1440",
        SYNC_DOODAD_UI_SCALE: "1.25",
      },
      ...fixed,
    });
    assert.equal(ctx.monitorCount, 3);
    assert.deepEqual(ctx.primaryResolution, { width: 2560, height: 1440 });
    assert.equal(ctx.uiScale, 1.25);
  });

  it("falls back without throwing on malformed env values", () => {
    const ctx = new MachineContext({
      env: {
        SYNC_DOODAD_MONITORS: "banana",
        SYNC_DOODAD_RESOLUTION: "not-a-resolution",
        SYNC_DOODAD_UI_SCALE: "-2",
      },
      ...fixed,
    });
    assert.equal(ctx.monitorCount, 1);
    assert.deepEqual(ctx.primaryResolution, { width: 1920, height: 1080 });
    assert.equal(ctx.uiScale, 1);
  });

  it("falls back on zero/negative monitor counts and zero resolution parts", () => {
    const ctx = new MachineContext({
      env: { SYNC_DOODAD_MONITORS: "0", SYNC_DOODAD_RESOLUTION: "0x1080" },
      ...fixed,
    });
    assert.equal(ctx.monitorCount, 1);
    assert.deepEqual(ctx.primaryResolution, { width: 1920, height: 1080 });
  });

  it("never throws when the host-fact providers throw", () => {
    const ctx = new MachineContext({
      env: {},
      hostname: () => {
        throw new Error("no hostname");
      },
      platform: () => {
        throw new Error("no platform");
      },
      arch: () => {
        throw new Error("no arch");
      },
    });
    assert.match(ctx.machineId, /^[0-9a-f]{16}$/);
  });

  it("toJSON returns a plain snapshot", () => {
    const ctx = new MachineContext({ env: { SYNC_DOODAD_MACHINE_ID: "m1" }, ...fixed });
    assert.deepEqual(ctx.toJSON(), {
      machineId: "m1",
      monitorCount: 1,
      primaryResolution: { width: 1920, height: 1080 },
      uiScale: 1,
    });
  });
});
