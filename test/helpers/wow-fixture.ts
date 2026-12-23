/**
 * Fixture WoW install trees built in `tmpdir()` for the WoW plugin
 * tests. No real WoW install exists on this machine; every test
 * builds its own tree here.
 */
import { mkdir, mkdtemp, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

export async function tempDir(prefix: string): Promise<string> {
  return realpath(await mkdtemp(join(tmpdir(), prefix)));
}

async function write(root: string, relative: string, contents: string): Promise<void> {
  const path = join(root, ...relative.split("/"));
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, contents);
}

export const AUCTIONATOR_LUA = `AuctionatorDB = {
  lastScan = 1700000000,
  prices = {
    ["12345"] = { price = 100, },
    ["67890"] = { price = 250, },
  },
}
`;

export const AUCTIONATOR_LUA_OLD = `AuctionatorDB = {
  lastScan = 1600000000,
  prices = {
    ["12345"] = { price = 90, },
  },
}
`;

export const ELVUI_LUA = `ElvDB = {
  profiles = {
    Default = {
      movers = { ["TopBar"] = { x = 10, y = 20, }, },
      anchors = { Anchor1 = { x = 1, y = 2, }, },
      uiScale = 1,
      theme = "dark",
    },
  },
}
ElvDBMover = { TopBar = { x = 10, y = 20, }, }
ElvUIConfig = { uiScale = 1, }
`;

export const ELVUI_LUA_LOCAL = `ElvDB = {
  profiles = {
    Default = {
      movers = { ["TopBar"] = { x = 777, y = 888, }, },
      anchors = { Anchor1 = { x = 42, y = 43, }, },
      uiScale = 1.5,
      theme = "local",
    },
  },
}
ElvDBMover = { TopBar = { x = 777, y = 888, }, }
ElvUIConfig = { uiScale = 1.5, }
`;

export const ELVUI_CHAR_LUA = `ElvDB = {
  profiles = {
    Default = {
      movers = { ["TopBar"] = { x = 99, y = 99, }, },
    },
  },
}
`;

export const BARTENDER_LUA = `BT4DB = {
  profiles = {
    Default = {
      anchors = { Bar1 = { x = 5, y = 6, }, },
      movers = { Bar1 = { x = 5, y = 6, }, },
      scale = 1,
    },
  },
}
`;

export const VUHDODB_LUA = `VuhDoDB = {
  profiles = {
    Default = {
      anchors = { Frame1 = { x = 7, y = 8, }, },
      movers = { Frame1 = { x = 7, y = 8, }, },
    },
  },
}
`;

export const PLAIN_LUA = `PlainData = { setting = "a", count = 1, }
`;

export const CUSTOM_LUA = `CustomDB = { lastSync = 42, }
`;

export const CONFIG_WTF = `SET gxResolution "1920x1080"
SET gxMaximize "1"
SET gxFullScreen "1"
SET realmListIndex "1"
SET accountName "MAIN"
`;

export const CONFIG_WTF_LOCAL = `SET gxResolution "2560x1440"
SET gxMaximize "0"
SET gxFullScreen "0"
SET realmListIndex "2"
SET accountName "MAIN"
`;

const TOCS: Record<string, string> = {
  Auctionator: `## Title: Auctionator
## Interface: 110200
## SavedVariables: AuctionatorDB
## X-Category: Economy
`,
  ElvUI: `## Title: ElvUI
## Interface: 110200
## SavedVariables: ElvDB, ElvDBMover, ElvUIConfig
## X-Category: Interface
`,
  Bartender4: `## Title: Bartender4
## Interface: 110200
## SavedVariables: BT4DB
## X-Category: Interface
`,
  VuhDo: `## Title: VuhDo
## Interface: 110200
## SavedVariables: VuhDoDB
## X-Category: Interface
`,
  PlainAddon: `## Title: Plain Addon
## Interface: 110200
## SavedVariables: PlainData
## X-Category: Misc
`,
  CustomAddon: `## Title: Custom Addon
## Interface: 110200
## SavedVariables: CustomDB
## X-SyncDoodad-Class: A
## X-Category: Misc
`,
};

export interface WowTreeOptions {
  /** Flavors to create (default `_retail_` and `_classic_`). */
  flavors?: string[];
  /** Omit these add-on SavedVariables files (by file basename). */
  omitSavedVariables?: string[];
  /** Overwrite these flavor-relative paths with given contents. */
  overrides?: Record<string, string>;
}

export async function makeWowTree(root: string, options: WowTreeOptions = {}): Promise<string> {
  const flavors = options.flavors ?? ["_retail_", "_classic_"];
  for (const flavor of flavors) {
    const account = flavor === "_classic_" ? "ALT" : "MAIN";
    const savedDir = `${flavor}/WTF/Account/${account}/SavedVariables`;
    const files: Record<string, string> = {
      "Auctionator.lua": AUCTIONATOR_LUA,
      "ElvUI.lua": ELVUI_LUA,
      "Bartender4.lua": BARTENDER_LUA,
      "VuhDo.lua": VUHDODB_LUA,
      "PlainAddon.lua": PLAIN_LUA,
      "CustomAddon.lua": CUSTOM_LUA,
    };
    if (flavor === "_retail_") {
      files["Broken.lua"] = "not valid lua !!!";
      files["Empty.lua"] = "-- only a comment\n";
    }
    for (const [name, contents] of Object.entries(files)) {
      if (options.omitSavedVariables?.includes(name)) continue;
      await write(root, `${savedDir}/${name}`, contents);
    }
    if (flavor === "_retail_") {
      await write(
        root,
        `${flavor}/WTF/Account/MAIN/Player1-Realm1/SavedVariables/ElvUI-Player1-Realm1.lua`,
        ELVUI_CHAR_LUA,
      );
      // Decoys that must never be collected.
      await write(root, `${flavor}/Cache/evil.lua`, "EvilDB = { x = 1, }\n");
      await write(root, `${flavor}/WTF/Logs/session.lua`, "LogDB = { x = 1, }\n");
      await write(
        root,
        `${flavor}/Interface/AddOns/Auctionator/Auctionator.lua`,
        "local addon = {}\n",
      );
    }
    for (const [addon, toc] of Object.entries(TOCS)) {
      await write(root, `${flavor}/Interface/AddOns/${addon}/${addon}.toc`, toc);
    }
    // A directory without a .toc is not a loadable add-on.
    await write(root, `${flavor}/Interface/AddOns/NoToc/readme.txt`, "no toc here\n");
    await write(root, `${flavor}/WTF/Config.wtf`, CONFIG_WTF);
  }
  for (const [relative, contents] of Object.entries(options.overrides ?? {})) {
    await write(root, relative, contents);
  }
  return root;
}
