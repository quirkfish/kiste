import { call, createApiClient, resolveServer } from "./connection.ts";
import type { Context } from "./context.ts";
import { CliError } from "./errors.ts";
import { CLI_VERSION } from "./version.ts";

const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

/**
 * `kiste --version`: die Version der CLI und, wenn ein Server bekannt ist, der Vergleich mit seiner (`GET /health`,
 * ohne Anmeldung). Der Vergleich lässt den Befehl nie scheitern: Ist der Server nicht erreichbar oder die
 * gespeicherte Anmeldung kaputt, gibt es nur eine Warnung (außer bei einem ungültigen `--server`, einem Aufruffehler).
 * Die Warnungen stehen mit `--json` im Ergebnis (`warnings`), sonst auf stderr.
 */
export async function showVersion(ctx: Context): Promise<void> {
  const warnings: string[] = [];
  let server: { url: string; version: string | null } | null = null;
  try {
    const url = await resolveServer(ctx);
    if (url) {
      server = { url, version: null };
      const api = createApiClient(ctx, { server: url }, { timeoutMs: 5000 }).api;
      server.version = (await call(url, api.GET("/health"))).version;
      if (server.version !== CLI_VERSION) {
        warnings.push(
          `The CLI (${CLI_VERSION}) and the server (${server.version}) have different versions. Download the matching CLI from ${url}/cli/kiste.mjs.`,
        );
      }
    }
  } catch (err) {
    if (err instanceof CliError && err.code === "usage") throw err;
    warnings.push(`Could not check the server version: ${message(err)}`);
  }
  const human = server?.version
    ? `kiste ${CLI_VERSION}\nserver ${server.version} (${server.url})`
    : `kiste ${CLI_VERSION}`;
  ctx.out.result({ version: CLI_VERSION, server, warnings }, human);
  for (const warning of warnings) ctx.out.note(`warning: ${warning}`);
}
