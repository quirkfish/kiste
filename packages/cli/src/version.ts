import pkg from "../package.json" with { type: "json" };

/** Vite replaces the name with the version from package.json at build time (`define` in vite.config.ts). */
declare const __KISTE_CLI_VERSION__: string | undefined;

/** The CLI version: built into the bundle, read from package.json when started directly (development, tests). */
export const CLI_VERSION: string =
  typeof __KISTE_CLI_VERSION__ === "string" ? __KISTE_CLI_VERSION__ : pkg.version;
