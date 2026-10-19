import { readFile } from "node:fs/promises";
import type { Context } from "hono";
import { errorBody } from "./errors.ts";

/** Pfad, unter dem der Server die CLI ausliefert (ADR 0010). */
export const CLI_BUNDLE_PATH = "/cli/kiste.mjs";

/**
 * `GET /cli/kiste.mjs`: die gebündelte CLI (`packages/cli/dist/kiste.mjs`), ohne Anmeldung, damit `curl -o kiste.mjs`
 * genügt. Fehlt die Datei (nicht gebaut), antwortet die Route mit 404 und JSON; der SPA-Fallback darf sie nie als HTML
 * ausliefern, sonst lädt jemand eine Webseite als Programm herunter. Die Datei wird bei jeder Anfrage gelesen: Sie ist
 * klein, wird selten geholt, und ein Neubau gilt ohne Neustart des Servers.
 */
export function cliBundleRoute(path: string | undefined) {
  return async (c: Context) => {
    let bundle: Buffer | undefined;
    try {
      bundle = path ? await readFile(path) : undefined;
    } catch (err) {
      // Nicht vorhanden oder ein Ordner; jeder andere Fehler (Rechte, Platte) ist ein Serverfehler.
      const code = (err as NodeJS.ErrnoException).code;
      if (code !== "ENOENT" && code !== "EISDIR") throw err;
    }
    if (!bundle) {
      return c.json(
        errorBody("not_found", "Die CLI ist in dieser Installation nicht enthalten"),
        404,
      );
    }
    return c.body(new Uint8Array(bundle), 200, {
      "Content-Type": "text/javascript; charset=utf-8",
      // Der Inhalt ist ein Programm, kein Dokument: nie als etwas anderes deuten.
      "X-Content-Type-Options": "nosniff",
      // Nach einem Update des Servers soll `curl` die neue CLI holen, nicht eine zwischengespeicherte.
      "Cache-Control": "no-cache",
    });
  };
}
