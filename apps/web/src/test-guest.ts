// The public guest routes for the fake server (see `test-utils.tsx`), modelled on the real server:
// `GET /shared/{token}` returns the allow-listed DTO, `…/files/{path}` the main file (with `Range`), `…/renditions/{kind}`
// a rendition from the DTO. Every invalid link is the same 404 `not_found`, without login.
import type { SharedAsset } from "@quirkfish/kiste-api";

const error = (status: number, code: string, message = code) =>
  Response.json({ error: { code, message } }, { status });

/** A guest link of the fake: the DTO and the content of the main file (default: empty). */
export type FakeShared = { asset: SharedAsset; content?: string };

/** A guest link's DTO with defaults: an image `hull.png` in version 2, valid until mid-2026. */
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
 * The guest routes; the fake reads `links` afresh on every request (no copy): if a test removes a link, it is revoked
 * from the next request on. `undefined` for other routes.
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
  if (!link) return error(404, "not_found", "This link is not valid (anymore)");
  const { version } = link.asset;
  if (!part) return Response.json(link.asset);
  const rest = rawRest.split("/").map(decodeURIComponent).join("/");
  if (part === "renditions") {
    const rendition = version.renditions.find((r) => r.kind === rest);
    if (!rendition) return error(404, "not_found", "File not found");
    return new Response("rendition", { headers: { "content-type": rendition.mime } });
  }
  if (rest !== version.file.path) return error(404, "not_found", "File not found");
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
