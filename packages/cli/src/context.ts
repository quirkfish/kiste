// Was ein Befehl zum Arbeiten bekommt. `Runtime` ist alles, was die CLI von außen braucht; `index.ts` füllt es mit dem
// echten Prozess, Tests mit Attrappen, so läuft `run` im Test ohne Kindprozess.
import { configFilePath, loadConfig, type StoredConfig } from "./config.ts";
import type { Output, Writer } from "./output.ts";
import type { Input } from "./prompt.ts";
import { stateFilePath } from "./state.ts";

export type Runtime = {
  env: Record<string, string | undefined>;
  stdin: Input;
  stdout: Writer;
  stderr: Writer;
  fetch: typeof fetch;
  platform: NodeJS.Platform;
  /** Home des Benutzers; `undefined`, wenn sich keines bestimmen lässt (z. B. UID ohne Eintrag im Container). */
  homedir: string | undefined;
  /** Bricht laufende Anfragen ab (Strg+C, SIGTERM): Sie enden als `cancelled`. Ohne: nicht abbrechbar. */
  signal?: AbortSignal;
};

export type Context = {
  readonly rt: Runtime;
  readonly out: Output;
  /** Die globalen Optionen: `--server` (nur wenn angegeben), `--json`, `--quiet`. */
  readonly flags: { server?: string; json: boolean; quiet: boolean };
  /** Pfad der Konfigurationsdatei (siehe `configFilePath`). */
  readonly configPath: string | undefined;
  /** Pfad der Datei mit dem Stand angefangener Uploads (siehe `stateFilePath`). */
  readonly statePath: string | undefined;
  /** Die gespeicherte Anmeldung, höchstens einmal gelesen; ihr Token ist als Geheimnis vermerkt. */
  loadConfig(): Promise<StoredConfig | undefined>;
};

export function createContext(rt: Runtime, out: Output, flags: Context["flags"]): Context {
  const configPath = configFilePath(rt.env, rt.platform, rt.homedir);
  let config: Promise<StoredConfig | undefined> | undefined;
  return {
    rt,
    out,
    flags,
    configPath,
    statePath: stateFilePath(rt.env, rt.platform, rt.homedir),
    loadConfig() {
      config ??= loadConfig(configPath).then((loaded) => {
        if (loaded?.token) out.addSecret(loaded.token);
        return loaded;
      });
      return config;
    },
  };
}
