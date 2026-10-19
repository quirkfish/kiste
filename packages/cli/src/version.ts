import pkg from "../package.json" with { type: "json" };

/** Vite ersetzt den Namen beim Bauen durch die Version aus package.json (`define` in vite.config.ts). */
declare const __KISTE_CLI_VERSION__: string | undefined;

/** Version der CLI: im Bundle fest eingebaut, beim direkten Start (Entwicklung, Tests) aus package.json. */
export const CLI_VERSION: string =
  typeof __KISTE_CLI_VERSION__ === "string" ? __KISTE_CLI_VERSION__ : pkg.version;
