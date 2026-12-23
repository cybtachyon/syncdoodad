/**
 * Standalone entry for the WoW settings view, used by
 * `settings.test.tsx` via `nsh test` (`open("./settings-entry.tsx")`).
 *
 * `App.tsx` imports the `WowSettingsView` component from
 * `./settings.tsx` directly; this entry exists only so the view can
 * be opened headlessly on its own, with deterministic sample
 * add-ons (one Class A, two Class B, one plain file) and the last
 * validated `onChange` emission rendered back for assertions.
 * No raw `fs`/`child_process`.
 */
import { mount, signal, Text, View } from "nsh";
import type { JSX } from "nsh";

import { defaultMachineIgnorePaths } from "./classify.js";
import { WowSettingsView, type SettingsAddon } from "./settings.tsx";

const SAMPLE_ADDONS: readonly SettingsAddon[] = [
  { dirName: "Auctionator", title: "Auctionator", syncClass: "A", machineIgnorePaths: [] },
  {
    dirName: "ElvUI",
    title: "ElvUI",
    syncClass: "B",
    machineIgnorePaths: defaultMachineIgnorePaths("ElvUI"),
  },
  {
    dirName: "Bartender4",
    title: "Bartender4",
    syncClass: "B",
    machineIgnorePaths: defaultMachineIgnorePaths("Bartender4"),
  },
  { dirName: "BigWigs", title: "BigWigs", syncClass: "file", machineIgnorePaths: [] },
];

function SettingsHarness(): JSX.Element {
  const lastEmitted = signal<string | null>(null);
  return (
    <View class="flex-1 gap-3 p-4 bg-background">
      <WowSettingsView
        addons={SAMPLE_ADDONS}
        onChange={(next) => lastEmitted.set(JSON.stringify(next))}
      />
      <Text class="text-lg text-foreground">Last emitted: {lastEmitted() ?? "none"}</Text>
    </View>
  );
}

mount(SettingsHarness);
