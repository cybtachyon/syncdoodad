/**
 * First-party World of Warcraft plugin: discovers every flavor and
 * every installed add-on, extracts SavedVariables + `Config.wtf`
 * into staging, and injects with Class A latest-wins and Class B
 * machine-ignore merging.
 */
export * from "./classify.js";
export * from "./discover.js";
export * from "./extract.js";
export * from "./inject.js";
export * from "./jailed-fs.js";
export * from "./manifest.js";
export * from "./meta.js";
export * from "./plugin.js";
export * from "./settings.js";
