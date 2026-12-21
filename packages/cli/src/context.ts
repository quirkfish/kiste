// What a command gets to work with. `Runtime` is everything the CLI needs from outside; `index.ts` fills it with the
// real process, tests with fakes, so `run` runs in tests without a child process.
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
  /** The user's home; `undefined` if none can be determined (e.g. a UID without an entry in a container). */
  homedir: string | undefined;
  /** Cancels running requests (Ctrl+C, SIGTERM): they end as `cancelled`. Without it: not cancellable. */
  signal?: AbortSignal;
};

export type Context = {
  readonly rt: Runtime;
  readonly out: Output;
  /** The global options: `--server` (only if given), `--json`, `--quiet`. */
  readonly flags: { server?: string; json: boolean; quiet: boolean };
  /** Path of the config file (see `configFilePath`). */
  readonly configPath: string | undefined;
  /** Path of the file with the state of started uploads (see `stateFilePath`). */
  readonly statePath: string | undefined;
  /** The saved logins, read at most once; their tokens are registered as secrets. */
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
        for (const { token } of Object.values(loaded?.servers ?? {})) out.addSecret(token);
        return loaded;
      });
      return config;
    },
  };
}
