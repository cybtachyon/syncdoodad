import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  FakeProcessSource,
  SysinfoProcessSource,
  findGameProcesses,
  isGameProcess,
  parsePsOutput,
  parseTasklistCsv,
  type CommandRunner,
  type ProcessInfo,
} from "../src/engine/process-source.js";

const wow: ProcessInfo = { pid: 101, executable: "Wow.exe", args: [] };
const classic: ProcessInfo = { pid: 102, executable: "WowClassic.exe", args: [] };

describe("parsePsOutput", () => {
  it("parses pid, comm and args, skipping the header", () => {
    const output = [
      "    PID COMMAND         COMMAND",
      "      1 systemd",
      "    101 Wow.exe        /games/wow/Wow.exe -config",
      '    202 bash           -c "echo hi there"',
      "",
    ].join("\n");
    assert.deepEqual(parsePsOutput(output), [
      { pid: 1, executable: "systemd", args: [] },
      {
        pid: 101,
        executable: "Wow.exe",
        args: ["/games/wow/Wow.exe", "-config"],
        commandLine: "/games/wow/Wow.exe -config",
      },
      {
        pid: 202,
        executable: "bash",
        args: ["-c", "echo hi there"],
        commandLine: '-c "echo hi there"',
      },
    ]);
  });

  it("returns [] for empty output", () => {
    assert.deepEqual(parsePsOutput(""), []);
  });
});

describe("parseTasklistCsv", () => {
  it("parses quoted CSV rows, including commas inside fields", () => {
    const output = [
      '"Image Name","PID","Session Name","Session#","Mem Usage"',
      '"Wow.exe","101","Console","1","1,234,567 K"',
      '"svchost.exe","202","Services","0","10,000 K"',
      "",
    ].join("\r\n");
    assert.deepEqual(parseTasklistCsv(output), [
      { pid: 101, executable: "Wow.exe", args: [] },
      { pid: 202, executable: "svchost.exe", args: [] },
    ]);
  });

  it("tolerates a missing header", () => {
    assert.deepEqual(parseTasklistCsv('"Wow.exe","101","Console","1","1 K"\n'), [
      { pid: 101, executable: "Wow.exe", args: [] },
    ]);
  });
});

describe("SysinfoProcessSource", () => {
  it("runs ps -eo pid,comm,args on Unix and parses the result", async () => {
    const calls: Array<[string, string[]]> = [];
    const runner: CommandRunner = async (command, args) => {
      calls.push([command, args]);
      return "    PID COMMAND\n    101 Wow.exe /games/wow/Wow.exe\n";
    };
    const source = new SysinfoProcessSource({ runner, platform: "linux" });
    assert.deepEqual(await source.listProcesses(), [
      { pid: 101, executable: "Wow.exe", args: ["/games/wow/Wow.exe"], commandLine: "/games/wow/Wow.exe" },
    ]);
    assert.deepEqual(calls, [["ps", ["-eo", "pid,comm,args"]]]);
  });

  it("runs tasklist /FO CSV on Windows and parses the result", async () => {
    const calls: Array<[string, string[]]> = [];
    const runner: CommandRunner = async (command, args) => {
      calls.push([command, args]);
      return '"Image Name","PID"\n"WowClassic.exe","55"\n';
    };
    const source = new SysinfoProcessSource({ runner, platform: "win32" });
    assert.deepEqual(await source.listProcesses(), [
      { pid: 55, executable: "WowClassic.exe", args: [] },
    ]);
    assert.deepEqual(calls, [["tasklist", ["/FO", "CSV"]]]);
  });

  it("propagates runner failures", async () => {
    const source = new SysinfoProcessSource({
      runner: async () => {
        throw new Error("ps missing");
      },
      platform: "linux",
    });
    await assert.rejects(() => source.listProcesses(), /ps missing/);
  });
});

describe("FakeProcessSource", () => {
  it("returns defensive copies", async () => {
    const source = new FakeProcessSource([wow]);
    const first = await source.listProcesses();
    first[0]!.args.push("mutated");
    first.push(classic);
    assert.deepEqual(await source.listProcesses(), [{ pid: 101, executable: "Wow.exe", args: [] }]);
  });

  it("supports set/add/remove/clear", async () => {
    const source = new FakeProcessSource();
    source.add(wow);
    source.add(classic);
    assert.equal(source.removeByPid(101), true);
    assert.equal(source.removeByPid(999), false);
    assert.deepEqual((await source.listProcesses()).map((p) => p.pid), [102]);
    source.setProcesses([wow]);
    assert.deepEqual((await source.listProcesses()).map((p) => p.pid), [101]);
    source.clear();
    assert.deepEqual(await source.listProcesses(), []);
  });
});

describe("game matching", () => {
  const options = { executables: ["Wow.exe", "WowClassic.exe"], gamePaths: ["/games/wow"] };

  it("matches exact basenames, including full paths", () => {
    assert.equal(isGameProcess(wow, options), true);
    assert.equal(isGameProcess(classic, options), true);
    assert.equal(isGameProcess({ pid: 1, executable: "C:\\Games\\Wow.exe", args: [] }, options), true);
    assert.equal(isGameProcess({ pid: 1, executable: "/games/wow/Wow.exe", args: [] }, options), true);
  });

  it("does not do fuzzy substring matching", () => {
    assert.equal(isGameProcess({ pid: 1, executable: "notwow.exe", args: [] }, options), false);
    assert.equal(isGameProcess({ pid: 1, executable: "Wow.exe.bak", args: [] }, options), false);
    // Mentioning the game in another process's args is not a match.
    assert.equal(
      isGameProcess({ pid: 1, executable: "editor.exe", args: ["C:\\Games\\Wow.exe"] }, options),
      false,
    );
    assert.equal(isGameProcess({ pid: 1, executable: "proton.exe", args: ["/games/wow/Wow.exe"] }, options), false);
  });

  it("is case-sensitive by default and case-insensitive on request", () => {
    const upper: ProcessInfo = { pid: 1, executable: "WOW.EXE", args: [] };
    assert.equal(isGameProcess(upper, options), false);
    assert.equal(isGameProcess(upper, { ...options, caseInsensitive: true }), true);
  });

  it("matches wine64-preloader only when its args contain a game path", () => {
    const preloader = (args: string[]): ProcessInfo => ({
      pid: 7,
      executable: "wine64-preloader",
      args,
    });
    assert.equal(isGameProcess(preloader(["/games/wow/Wow.exe"]), options), true);
    assert.equal(isGameProcess(preloader(["/games/other/Other.exe"]), options), false);
    assert.equal(isGameProcess(preloader([]), options), false);
    // Without configured game paths, a bare preloader never matches.
    assert.equal(isGameProcess(preloader(["/games/wow/Wow.exe"]), { executables: options.executables }), false);
  });

  it("findGameProcesses returns only matches, in order", () => {
    const found = findGameProcesses(
      [
        { pid: 1, executable: "bash", args: [] },
        wow,
        { pid: 2, executable: "notwow.exe", args: [] },
        classic,
      ],
      options,
    );
    assert.deepEqual(found.map((p) => p.pid), [101, 102]);
  });
});
