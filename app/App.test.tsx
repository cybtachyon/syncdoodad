import { expect, open, test } from "nsh/test";

// Tall viewport so the settings panel opened below the header is
// laid out (only visible texts are pressable).
const VIEWPORT = { platform: "windows", width: 900, height: 1600 } as const;

test("renders the plugin list, Syncthing status and last sync", async () => {
  const app = await open("./App.tsx", VIEWPORT);
  expect(app.texts()).toContain("Sync Doodad");
  expect(app.texts()).toContain("World of Warcraft");
  expect(app.texts()).toContain("Syncthing: Unknown");
  expect(app.texts()).toContain("No sync yet");
});

test("opens WoW settings and toggles a flavor back to all", async () => {
  const app = await open("./App.tsx", VIEWPORT);
  await app.press("World of Warcraft");
  await app.waitFor("text:Enabled flavors: all");
  expect(app.texts()).toContain("Enabled flavors: all");
  await app.press("_retail_");
  expect(app.texts()).toContain(
    "Enabled flavors: _classic_, _forever_, _ptr_, _classic_ptr_, _classic_era_",
  );
  await app.press("_retail_");
  expect(app.texts()).toContain("Enabled flavors: all");
});

test("closing the main window hides it without quitting", async () => {
  const app = await open("./App.tsx", VIEWPORT);
  expect(app.windowIds()).toContain("main");
  await app.window("main").pressClose();
  expect(app.quit()).toBe(false);
  expect(app.windowIds()).toContain("main");
});
