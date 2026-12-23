/**
 * Sync Doodad NSH host shell (TASK-010).
 *
 * A tray/status window listing installed plugins, Syncthing status and
 * the last sync result. The background sync/watch loops live in the
 * headless worker (`src/` + `plugins/wow`); this view is presentation
 * only: it receives initial data as props and reports WoW settings
 * changes through `onWowSettingsChange`. No raw `fs`/`child_process`.
 *
 * Window lifecycle (verified against NSH 0.10.1, `nsh/desktop`):
 * - The main window is declared with `closeOnPress={false}` and
 *   `onClosePress` hides it via `Window.get("main")?.hide()` instead of
 *   closing it, so closing the window keeps the tray app (and the
 *   worker) alive. `Application.setQuitMode("explicit")` (also
 *   `nsh.json` `"application": { "quitMode": "explicit" }`) is the
 *   backstop: the app only quits through the tray menu's Quit item or
 *   the Quit button below, both of which call `Application.quit()`.
 * - `Application.on("reopen")` and a second launch (nsh.json
 *   `"singleInstance": true`) re-focus the main window.
 *
 * `nsh.json` declares no `"rust": "./ext"` entry: the `ext/` crate's
 * `nsh` binding is still unverified against a real `nsh` CLI (its
 * `nsh` feature is default-off), so the host build currently links
 * the TypeScript worker path only. Do not declare a Rust entry until
 * `ext/` actually builds as an nshm with the installed `nsh`.
 */
import { effect, mount, signal, Text, View } from "nsh";
import type { JSX } from "nsh";
import { Application, Tray, Window } from "nsh/desktop";

import { WOW_MANIFEST } from "../plugins/wow/manifest.js";
import { DEFAULT_WOW_SETTINGS, validateSettings, type WowSettings } from "../plugins/wow/settings.js";
import { WowSettingsView, type SettingsAddon } from "../plugins/wow/settings.tsx";

/** Syncthing sidecar state as reported by the host/worker. */
export type SyncthingStatus = "unknown" | "running" | "stopped" | "error";

export interface PluginSummary {
  id: string;
  displayName: string;
}

export interface AppProps {
  /** Installed plugins; defaults to the first-party WoW plugin. */
  plugins?: readonly PluginSummary[];
  syncthingStatus?: SyncthingStatus;
  /** Human-readable last sync result, or `null` when nothing synced yet. */
  lastSync?: string | null;
  wowSettings?: WowSettings;
  /** Discovered add-ons for the WoW settings view (host-supplied data). */
  addons?: readonly SettingsAddon[];
  onWowSettingsChange?: (settings: WowSettings) => void;
}

const DEFAULT_PLUGINS: readonly PluginSummary[] = [
  { id: WOW_MANIFEST.id, displayName: WOW_MANIFEST.displayName },
];

function syncthingLabel(status: SyncthingStatus): string {
  switch (status) {
    case "running":
      return "Syncthing: Running";
    case "stopped":
      return "Syncthing: Stopped";
    case "error":
      return "Syncthing: Error";
    case "unknown":
      return "Syncthing: Unknown";
  }
}

function initialWowSettings(raw: WowSettings | undefined): WowSettings {
  try {
    return validateSettings(raw ?? undefined);
  } catch {
    return { ...DEFAULT_WOW_SETTINGS };
  }
}

export function App(props: AppProps = {}): JSX.Element {
  const plugins = props.plugins ?? DEFAULT_PLUGINS;
  const addons = props.addons ?? [];
  const showWowSettings = signal(false);
  const syncthingStatus = signal<SyncthingStatus>(props.syncthingStatus ?? "unknown");
  const lastSync = signal<string | null>(props.lastSync ?? null);
  const wowSettings = signal<WowSettings>(initialWowSettings(props.wowSettings));

  effect(() => {
    Application.setQuitMode("explicit");
    Tray.set({
      tooltip: "Sync Doodad",
      menu: [
        {
          label: "Open Sync Doodad",
          onSelect: () => {
            Window.get("main")?.show();
            Window.get("main")?.focus();
          },
        },
        { type: "separator" },
        { label: "Quit Sync Doodad", role: "quit" },
      ],
      onClick: () => {
        Window.get("main")?.show();
        Window.get("main")?.focus();
      },
    });
    Application.on("reopen", () => {
      Window.get("main")?.show();
      Window.get("main")?.focus();
    });
    Application.on("secondInstance", () => {
      Window.get("main")?.show();
      Window.get("main")?.focus();
    });
  });

  return (
    <Window
      id="main"
      kind="normal"
      title="Sync Doodad"
      defaultSize={{ width: 720, height: 560 }}
      closeOnPress={false}
      onClosePress={() => {
        Window.get("main")?.hide();
      }}
    >
      <View class="flex-1 gap-4 p-4 bg-background">
        <Text class="text-3xl font-semibold text-foreground">Sync Doodad</Text>
        <Text class="text-lg text-foreground">{syncthingLabel(syncthingStatus())}</Text>
        <Text class="text-lg text-foreground">
          {lastSync() === null ? "No sync yet" : `Last sync: ${lastSync() ?? ""}`}
        </Text>
        <Text class="text-xl font-semibold text-foreground">Plugins</Text>
        {plugins.map((plugin) => (
          <View
            testID={`plugin-${plugin.id}`}
            role="button"
            onPress={() => {
              if (plugin.id === WOW_MANIFEST.id) showWowSettings.set(true);
            }}
            class="flex-row items-center gap-2 p-3 rounded-lg"
          >
            <Text class="text-lg text-foreground">{plugin.displayName}</Text>
            <Text class="text-lg text-foreground">Settings</Text>
          </View>
        ))}
        {showWowSettings() ? (
          <View class="gap-3">
            <WowSettingsView
              initialSettings={wowSettings()}
              addons={addons}
              onChange={(next) => {
                wowSettings.set(next);
                props.onWowSettingsChange?.(next);
              }}
            />
            <View
              role="button"
              testID="close-wow-settings"
              onPress={() => showWowSettings.set(false)}
              class="p-3 rounded-lg"
            >
              <Text class="text-lg text-foreground">Close settings</Text>
            </View>
          </View>
        ) : null}
        <View
          role="button"
          testID="quit"
          onPress={() => {
            Application.quit();
          }}
          class="p-3 rounded-lg"
        >
          <Text class="text-lg text-foreground">Quit Sync Doodad</Text>
        </View>
      </View>
    </Window>
  );
}

mount(App);
