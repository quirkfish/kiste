import { readFile } from "node:fs/promises";
import type { Context } from "hono";
import { errorBody } from "./errors.ts";

/** Path under which the server serves the CLI (ADR 0010). */
export const CLI_BUNDLE_PATH = "/cli/kiste.mjs";

/**
 * `GET /cli/kiste.mjs`: the bundled CLI (`packages/cli/dist/kiste.mjs`), without sign-in, so that `curl -o kiste.mjs`
 * is enough. If the file is missing (not built), the route answers 404 with JSON; the SPA fallback must never serve
 * it as HTML, or someone downloads a web page as a program. The file is read on every request: it is small, rarely
 * fetched, and a rebuild takes effect without restarting the server.
 */
export function cliBundleRoute(path: string | undefined) {
  return async (c: Context) => {
    let bundle: Buffer | undefined;
    try {
      bundle = path ? await readFile(path) : undefined;
    } catch (err) {
      // Missing or a directory; any other error (permissions, disk) is a server error.
      const code = (err as NodeJS.ErrnoException).code;
      if (code !== "ENOENT" && code !== "EISDIR") throw err;
    }
    if (!bundle) {
      return c.json(errorBody("not_found", "The CLI is not included in this installation"), 404);
    }
    return c.body(new Uint8Array(bundle), 200, {
      "Content-Type": "text/javascript; charset=utf-8",
      // The content is a program, not a document: never interpret it as anything else.
      "X-Content-Type-Options": "nosniff",
      // After a server update, `curl` should fetch the new CLI, not a cached one.
      "Cache-Control": "no-cache",
    });
  };
}
