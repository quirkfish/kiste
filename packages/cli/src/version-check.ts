import { call, createApiClient, resolveServer } from "./connection.ts";
import type { Context } from "./context.ts";
import { CliError } from "./errors.ts";
import { CLI_VERSION } from "./version.ts";

const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

/**
 * `kiste --version`: the CLI version and, if a server is known, the comparison with the server's (`GET /health`,
 * without login). The comparison never makes the command fail: if the server is unreachable or the saved login is
 * broken, there is only a warning (except for an invalid `--server`, which is a usage error). With `--json` the
 * warnings are in the result (`warnings`), otherwise on stderr.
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
