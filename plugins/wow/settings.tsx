/**
 * WoW settings view (TASK-010): on-demand UI bound to the pure
 * `WowSettings` model in `settings.ts`.
 *
 * Pure presentation: the host/worker supplies discovered add-ons as
 * plain data (already classified by `classify.ts`) and receives every
 * change back through `onChange` as a `validateSettings`-checked
 * `WowSettings`. No raw `fs`, `child_process`, or Syncthing calls.
 *
 * Note: this file shares the basename `settings` with `settings.ts`.
 * Imports between them must use explicit extensions (`./settings.js`
 * for the model, `./settings.tsx` for this view) — an extensionless
 * `./settings` import is ambiguous between the two.
 */
import { computed, signal, Text, View } from "nsh";
import type { JSX } from "nsh";

import { WOW_FLAVORS } from "./manifest.js";
import {
  DEFAULT_WOW_SETTINGS,
  validateSettings,
  type WowSettings,
} from "./settings.js";

/** One discovered add-on, as classified for display by the host. */
export interface SettingsAddon {
  /** Directory name under `Interface/AddOns`. */
  dirName: string;
  /** Display title (`.toc` `## Title`, falling back to `dirName`). */
  title: string;
  /** Sync class: `A` latest-wins, `B` machine-specific, `file` plain. */
  syncClass: "A" | "B" | "file";
  /** Machine-specific dot paths kept local on inject (Class B). */
  machineIgnorePaths: readonly string[];
}

export interface WowSettingsViewProps {
  /** Starting settings; normalized through `validateSettings`. */
  initialSettings?: WowSettings;
  /** Discovered add-ons to list; defaults to none. */
  addons?: readonly SettingsAddon[];
  /** Called with the validated settings after every change. */
  onChange?: (settings: WowSettings) => void;
}

/** Every flavor enabled by `settings`, in manifest order. */
export function enabledFlavorList(settings: WowSettings): string[] {
  if (settings.enabledFlavors === "all") return [...WOW_FLAVORS];
  return [...settings.enabledFlavors];
}

/**
 * Draft with `flavor` toggled. Selecting every flavor collapses the
 * explicit list back to `"all"`; deselecting the last flavor yields
 * an empty explicit list (still valid).
 */
export function toggleFlavor(settings: WowSettings, flavor: string): WowSettings {
  const enabled = enabledFlavorList(settings);
  const next = enabled.includes(flavor)
    ? enabled.filter((entry) => entry !== flavor)
    : [...enabled, flavor];
  const ordered = WOW_FLAVORS.filter((entry) => next.includes(entry));
  return {
    ...settings,
    enabledFlavors: ordered.length === WOW_FLAVORS.length ? "all" : ordered,
  };
}

/** Draft with `dirName` added to (or removed from) `excludedAddons`. */
export function toggleAddonExcluded(settings: WowSettings, dirName: string): WowSettings {
  const excluded = settings.excludedAddons.includes(dirName)
    ? settings.excludedAddons.filter((entry) => entry !== dirName)
    : [...settings.excludedAddons, dirName];
  return { ...settings, excludedAddons: excluded };
}

/** Draft with `includeConfigWtf` flipped. */
export function toggleIncludeConfigWtf(settings: WowSettings): WowSettings {
  return { ...settings, includeConfigWtf: !settings.includeConfigWtf };
}

function badgeLabel(syncClass: SettingsAddon["syncClass"]): string {
  switch (syncClass) {
    case "A":
      return "Class A";
    case "B":
      return "Class B";
    case "file":
      return "File";
  }
}

function machineIgnoreSummary(addon: SettingsAddon): string {
  if (addon.machineIgnorePaths.length === 0) return "No machine-specific paths";
  const count = addon.machineIgnorePaths.length;
  return `${count} machine-specific path${count === 1 ? "" : "s"} kept local`;
}

function initialSettings(raw: WowSettings | undefined): WowSettings {
  try {
    return validateSettings(raw ?? undefined);
  } catch {
    return { ...DEFAULT_WOW_SETTINGS };
  }
}

export function WowSettingsView(props: WowSettingsViewProps): JSX.Element {
  const settings = signal<WowSettings>(initialSettings(props.initialSettings));
  const addons = props.addons ?? [];
  // Derived from the signal inside JSX bindings: NSH re-runs JSX
  // expressions when a signal they read changes, but a plain
  // `settings()` read in this body would be a one-time snapshot.
  const enabled = computed(() => enabledFlavorList(settings()));

  const emit = (draft: WowSettings): void => {
    let next: WowSettings;
    try {
      next = validateSettings(draft);
    } catch {
      return; // Never emit settings the model would reject.
    }
    settings.set(next);
    props.onChange?.(next);
  };

  return (
    <View class="gap-3">
      <Text class="text-2xl font-semibold text-foreground">World of Warcraft</Text>
      <Text class="text-lg text-foreground">
        {settings().enabledFlavors === "all"
          ? "Enabled flavors: all"
          : enabled().length === 0
            ? "Enabled flavors: none"
            : `Enabled flavors: ${enabled().join(", ")}`}
      </Text>
      {WOW_FLAVORS.map((flavor) => {
        const isEnabled = enabled().includes(flavor);
        return (
          <View
            testID={`flavor-${flavor}`}
            role="button"
            onPress={() => emit(toggleFlavor(settings(), flavor))}
            class="flex-row items-center gap-2 p-3 rounded-lg"
          >
            <Text class="text-lg text-foreground">{flavor}</Text>
            <Text class="text-lg text-foreground">{isEnabled ? "Enabled" : "Disabled"}</Text>
          </View>
        );
      })}
      <View
        role="button"
        testID="config-wtf"
        onPress={() => emit(toggleIncludeConfigWtf(settings()))}
        class="p-3 rounded-lg"
      >
        <Text class="text-lg text-foreground">
          {settings().includeConfigWtf ? "Include Config.wtf" : "Exclude Config.wtf"}
        </Text>
      </View>
      <Text class="text-lg text-foreground">Exit debounce: {settings().debounceMs} ms</Text>
      <Text class="text-xl font-semibold text-foreground">Add-ons</Text>
      <Text class="text-lg text-foreground">
        {settings().excludedAddons.length === 0
          ? "Excluded add-ons: none"
          : `Excluded add-ons: ${settings().excludedAddons.join(", ")}`}
      </Text>
      {addons.length === 0 ? (
        <Text class="text-lg text-foreground">No add-ons discovered yet.</Text>
      ) : (
        addons.map((addon) => {
          const excluded = settings().excludedAddons.includes(addon.dirName);
          return (
            <View class="gap-1 p-3 rounded-lg">
              <Text class="text-lg font-semibold text-foreground">{addon.title}</Text>
              <Text class="text-lg text-foreground">
                {addon.dirName} — {badgeLabel(addon.syncClass)}
              </Text>
              <Text class="text-lg text-foreground">{machineIgnoreSummary(addon)}</Text>
              <View
                role="button"
                testID={`addon-${addon.dirName}-toggle`}
                onPress={() => emit(toggleAddonExcluded(settings(), addon.dirName))}
                class="p-2 rounded-lg"
              >
                <Text class="text-lg text-foreground">
                  {excluded ? `Include ${addon.dirName}` : `Exclude ${addon.dirName}`}
                </Text>
              </View>
            </View>
          );
        })
      )}
    </View>
  );
}
