// Die öffentlichen Gast-Routen für den Fake-Server (siehe `test-utils.tsx`), nach dem Vorbild des echten Servers (#213):
// `GET /shared/{token}` liefert die Whitelist-DTO, `…/files/{path}` die Hauptdatei (mit `Range`), `…/renditions/{kind}`
// eine Rendition aus der DTO. Jeder ungültige Link ist dieselbe 404 `not_found`, ohne Anmeldung.
import type { SharedAsset } from "@kiste/api";

const error = (status: number, code: string, message = code) =>
  Response.json({ error: { code, message } }, { status });

/** Ein Gast-Link des Fakes: die DTO und der Inhalt der Hauptdatei (Vorgabe: leer). */
export type FakeShared = { asset: SharedAsset; content?: string };

/** Die DTO eines Gast-Links mit Standardwerten: ein Bild `hull.png` in Version 2, gültig bis Mitte 2026. */
export function sharedAsset(
  fields: Partial<Omit<SharedAsset, "version">> & {
    version?: Partial<SharedAsset["version"]>;
  } = {},
): SharedAsset {
  const { version, ...rest } = fields;
  return {
    name: "Hull",
    type: "image",
    expiresAt: "2026-06-30T12:00:00.000Z",
    ...rest,
    version: {
      number: 2,
      file: { path: "hull.png", size: 2048, mime: "image/png" },
      renditions: [],
      ...version,
    },
  };
}

/**
 * Die Gast-Routen; `links` liest der Fake bei jeder Anfrage neu (ohne Kopie): Entfernt ein Test einen Link, ist er ab
 * der nächsten Anfrage widerrufen. `undefined` für andere Routen.
 */
export function guestApi(
  links: Record<string, FakeShared>,
  route: string,
  request: Request,
): Response | undefined {
  const match = route.match(/^GET \/shared\/([^/]+)(?:\/(files|renditions)\/(.+))?$/);
  if (!match) return undefined;
  const [, rawToken = "", part, rawRest = ""] = match;
  const link = links[decodeURIComponent(rawToken)];
  if (!link) return error(404, "not_found", "Dieser Link ist nicht (mehr) gültig");
  const { version } = link.asset;
  if (!part) return Response.json(link.asset);
  const rest = rawRest.split("/").map(decodeURIComponent).join("/");
  if (part === "renditions") {
    const rendition = version.renditions.find((r) => r.kind === rest);
    if (!rendition) return error(404, "not_found", "Datei nicht gefunden");
    return new Response("rendition", { headers: { "content-type": rendition.mime } });
  }
  if (rest !== version.file.path) return error(404, "not_found", "Datei nicht gefunden");
  const content = link.content ?? "";
  const range = request.headers.get("range")?.match(/^bytes=(\d+)-(\d+)$/);
  if (range) {
    const [start, end] = [Number(range[1]), Number(range[2])];
    return new Response(content.slice(start, end + 1), {
      status: 206,
      headers: { "content-type": version.file.mime },
    });
  }
  return new Response(content, { headers: { "content-type": version.file.mime } });
}
