import { expect, open, test } from "nsh/test";

// Tall viewport: the settings list is longer than a phone-sized
// 390x844 surface, and only laid-out (visible) texts are pressable.
const VIEWPORT = { platform: "windows", width: 900, height: 1600 } as const;

test("renders add-ons with Class A/B badges and machine-ignore summaries", async () => {
  const app = await open("./settings-entry.tsx", VIEWPORT);
  expect(app.texts()).toContain("Auctionator — Class A");
  expect(app.texts()).toContain("ElvUI — Class B");
  expect(app.texts()).toContain("Bartender4 — Class B");
  expect(app.texts()).toContain("7 machine-specific paths kept local");
  expect(app.texts()).toContain("BigWigs");
  expect(app.texts()).toContain("No machine-specific paths");
  expect(app.texts()).toContain("Enabled flavors: all");
});

test("toggling a flavor emits validated settings", async () => {
  const app = await open("./settings-entry.tsx", VIEWPORT);
  await app.press("_retail_");
  expect(app.texts()).toContain(
    "Enabled flavors: _classic_, _forever_, _ptr_, _classic_ptr_, _classic_era_",
  );
  expect(app.texts().join(" ")).toContain('"enabledFlavors":["_classic_","_forever_","_ptr_","_classic_ptr_","_classic_era_"]');
});

test("excluding an add-on emits validated settings", async () => {
  const app = await open("./settings-entry.tsx", VIEWPORT);
  await app.press("Exclude Auctionator");
  expect(app.texts()).toContain("Include Auctionator");
  expect(app.texts()).toContain("Excluded add-ons: Auctionator");
  expect(app.texts().join(" ")).toContain('"excludedAddons":["Auctionator"]');
  await app.press("Include Auctionator");
  expect(app.texts()).toContain("Excluded add-ons: none");
});

test("toggles Config.wtf inclusion", async () => {
  const app = await open("./settings-entry.tsx", VIEWPORT);
  expect(app.texts()).toContain("Include Config.wtf");
  await app.press("Include Config.wtf");
  expect(app.texts()).toContain("Exclude Config.wtf");
});
