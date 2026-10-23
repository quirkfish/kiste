// Gast-Routen (F-76, ADR 0019): Wer einen Gast-Link hat, sieht genau die eine eingefrorene Version, ohne Konto. Drei
// öffentliche Routen unter `/shared/{token}`: die Whitelist-DTO, die zugelassenen Dateien nach Pfad und die zugelassenen
// Renditions nach Art. Der Gast ist kein `Actor`: Diese Routen lesen `c.get("actor")` nie, die Berechtigung kommt allein
// aus der Link-Zeile (`resolveShareLink`), Asset und Version ebenso; der Client nennt nur Token und Pfad bzw. Art.
// Dateien und Renditions gibt es nur über `sharedFile`/`sharedRendition` aus dem Kern, nie über `/blobs/{sha256}`.
import { createRoute, z } from "@hono/zod-openapi";
import { ASSET_TYPES, DomainError } from "@kiste/core";
import {
  type Db,
  getSharedView,
  type ResolvedShareLink,
  resolveShareLink,
  SHARED_RENDITION_KINDS,
  type SharedView,
  sharedFile,
  sharedRendition,
  touchShareLink,
} from "@kiste/core/db";
import { MODEL_UNITS, MODEL_UP_AXES, type ModelUnit } from "@kiste/core/model-orientation";
import type { BlobStore } from "@kiste/core/storage";
import type { Context } from "hono";
import { apiMiddleware } from "../access.ts";
import { type ServeBlobOptions, serveBlob } from "../download.ts";
import { createRouter, type Env, errorResponse, json } from "../openapi.ts";
import { markSuspicious } from "../request-log.ts";

/** Die eine Meldung für jeden ungültigen Link (unbekannt, abgelaufen, widerrufen, Bindung verletzt), kein Orakel. */
export const SHARED_LINK_INVALID = "Dieser Link ist nicht (mehr) gültig";
/** Die eine Meldung für eine Datei oder Art, die es nicht gibt oder die Gäste nicht bekommen (nur bei gültigem Link). */
const SHARED_FILE_NOT_FOUND = "Datei nicht gefunden";

/** Dateien und Renditions: jeder Abruf geht durch die Linkprüfung; ETag, Range und 304 bleiben (ADR 0019). */
const GUEST_FILE: ServeBlobOptions = { cacheControl: "private, no-cache" };
/** JSON der Gast-Routen, auch ihre Fehler. */
const GUEST_JSON_CACHE = "private, no-store";

const tags = ["Gast-Links"];

const SharedFileSchema = z
  .object({ path: z.string(), size: z.number().int(), mime: z.string() })
  .strict()
  .openapi("SharedFile", {
    description:
      "Die Hauptdatei der Version, abrufbar unter `/shared/{token}/files/{path}` (ohne SHA-256)",
  });

const SharedRenditionSchema = z
  .object({ kind: z.string(), size: z.number().int(), mime: z.string() })
  .strict()
  .openapi("SharedRendition", {
    description: `Eine Rendition, abrufbar unter \`/shared/{token}/renditions/{kind}\`; nur ${SHARED_RENDITION_KINDS.map((k) => `\`${k}\``).join(" und ")}`,
  });

/**
 * Die Gastsicht, eine Whitelist: neu gebaut, nie aus `AssetSchema` oder `VersionSchema` abgeleitet, `.strict()`. Ein
 * neues internes Feld erscheint bei Gästen erst, wenn jemand es hier hineinschreibt.
 */
export const SharedAssetSchema = z
  .object({
    name: z.string(),
    type: z.enum(ASSET_TYPES),
    expiresAt: z.string().openapi({ description: "Ablauf des Links („gültig bis …“)" }),
    version: z
      .object({
        number: z.number().int().openapi({ description: "Nummer der eingefrorenen Version" }),
        file: SharedFileSchema,
        renditions: z.array(SharedRenditionSchema).openapi({
          description:
            "Nur, was es gibt: Kurz nach dem Hochladen fehlt das Thumbnail noch (der Job läuft), `[]` ist gültig",
        }),
        image: z
          .object({ width: z.number().positive(), height: z.number().positive() })
          .strict()
          .optional()
          .openapi({ description: "Nur bei Bildern mit ausgelesener Größe" }),
        model: z
          .object({
            triangles: z.number().optional(),
            size: z.tuple([z.number(), z.number(), z.number()]).optional().openapi({
              description:
                "Kantenlängen der Bounding Box in Metern (Breite, Höhe, Tiefe; bei OBJ/STL mit `unit` und `up` umgerechnet)",
            }),
            fromPreview: z.boolean().openapi({
              description:
                "Die Werte stammen aus der Rendition `preview-glb`, weil die Hauptdatei kein glTF, OBJ oder STL ist",
            }),
            up: z.enum(MODEL_UP_AXES).optional().openapi({
              description:
                "Nur bei OBJ/STL: die Achse, die in der Datei oben ist (`metadata.model.up`, ohne Angabe `y`)",
            }),
            unit: z
              .enum(MODEL_UNITS as [ModelUnit, ...ModelUnit[]])
              .optional()
              .openapi({
                description:
                  "Nur bei OBJ/STL: die Einheit der Datei (`metadata.model.unit`, ohne Angabe `m`)",
              }),
          })
          .strict()
          .optional()
          .openapi({
            description:
              "Bei Modellen mit ausgelesenen Kennzahlen (`triangles` oder `size`) und bei jedem OBJ/STL (wegen `up` und `unit`)",
          }),
      })
      .strict(),
  })
  .strict()
  .openapi("SharedAsset");

/** Baut die DTO Feld für Feld aus der geprüften Gastsicht des Kerns. */
function toSharedAssetDto(view: SharedView): z.infer<typeof SharedAssetSchema> {
  const { version } = view;
  return {
    name: view.name,
    type: view.type,
    expiresAt: view.expiresAt.toISOString(),
    version: {
      number: version.number,
      file: { path: version.file.path, size: version.file.size, mime: version.file.mime },
      renditions: version.renditions.map((r) => ({ kind: r.kind, size: r.size, mime: r.mime })),
      ...(version.image
        ? { image: { width: version.image.width, height: version.image.height } }
        : {}),
      ...(version.model
        ? {
            model: {
              ...(version.model.triangles !== undefined
                ? { triangles: version.model.triangles }
                : {}),
              ...(version.model.size ? { size: version.model.size } : {}),
              fromPreview: version.model.fromPreview,
              ...(version.model.up ? { up: version.model.up } : {}),
              ...(version.model.unit ? { unit: version.model.unit } : {}),
            },
          }
        : {}),
    },
  };
}

const TOKEN_DESCRIPTION =
  "Das Token aus dem Gast-Link (`/s/<token>`). Es ist das Geheimnis: Wer es hat, sieht die Version. Keine Prüfung der Form, ein kaputtes oder zu langes Token antwortet wie ein unbekanntes";

const TokenParam = z.object({
  token: z
    .string()
    .openapi({ param: { name: "token", in: "path" }, description: TOKEN_DESCRIPTION }),
});

const COMMON = `Ohne Anmeldung (\`security: []\`); keine Agenten-API: Ein API-Token, ein Cookie oder eine Rolle ändern nichts an der Antwort. Ein mitgeschicktes ungültiges Bearer-Token ergibt wie überall 401. Jeder ungültige Link (unbekannt, abgelaufen, widerrufen, Ersteller deaktiviert oder ohne Rolle ab Bearbeiter im jetzigen Projekt, Asset oder Projekt archiviert) antwortet gleich: 404 \`not_found\` „${SHARED_LINK_INVALID}“, gleicher Body, gleiche Header. Kein CORS: Es gibt keine \`Access-Control-*\`-Header. Jede Antwort trägt \`X-Robots-Tag: noindex, nofollow\`.`;

const FILES_RULE = `Zugelassen sind die Hauptdatei und, nur wenn sie ein \`.gltf\` ist, die Extra-Dateien der Version (Buffer und Texturen laden relativ zur Adresse nach). Renditions nur ${SHARED_RENDITION_KINDS.map((k) => `\`${k}\``).join(" und ")}. Alles andere antwortet wie eine unbekannte Datei: 404 \`not_found\` „${SHARED_FILE_NOT_FOUND}“. Dateien kommen für Gäste nur über diese Routen, nie über \`/blobs/{sha256}\`.`;

const linkInvalid = (description = `Link ungültig: 404 \`not_found\` „${SHARED_LINK_INVALID}“`) =>
  errorResponse(description);

const fileResponses = {
  200: {
    description: "Ganze Datei",
    content: { "application/octet-stream": { schema: z.string().openapi({ format: "binary" }) } },
  },
  206: { description: "Teilbereich (`Range`)" },
  304: { description: "Unverändert (`If-None-Match`, ETag)" },
  401: errorResponse("Ungültiges Bearer-Token mitgeschickt"),
  404: linkInvalid(
    `Link ungültig (404 \`not_found\` „${SHARED_LINK_INVALID}“) oder Datei bzw. Art nicht vorhanden oder nicht zugelassen (404 \`not_found\` „${SHARED_FILE_NOT_FOUND}“)`,
  ),
  416: { description: "Bereich nicht erfüllbar" },
};

export function sharedRoutes(db: Db, blobs: BlobStore) {
  const router = createRouter();

  // Header auf jeder Antwort der Gast-Routen, auch auf Fehlern und auf denen von `serveBlob`. Markiert, damit sie nicht
  // als Route zählt (sonst bräuchte sie einen Eintrag in `ROUTE_ACCESS`, und `endpointKey` fände sie zuerst).
  router.use(
    "/shared/*",
    apiMiddleware(async (c, next) => {
      await next();
      c.res.headers.set("X-Robots-Tag", "noindex, nofollow");
      if (!c.res.headers.has("Cache-Control")) {
        c.res.headers.set("Cache-Control", GUEST_JSON_CACHE);
      }
    }),
  );

  /**
   * Der Link zum Token oder die eine 404 für jeden ungültigen Fall, mit einer `warn`-Zeile im Log (ohne Token, das
   * Request-Log schwärzt den Pfad) und nie einer Zeile in der Datenbank (ADR 0018).
   */
  const resolve = (c: Context<Env>, token: string, now: Date): ResolvedShareLink => {
    const link = resolveShareLink(db, token, now);
    if (!link) {
      markSuspicious(c, "share_link_invalid");
      throw new DomainError("not_found", SHARED_LINK_INVALID);
    }
    return link;
  };
  const fileNotFound = () => new DomainError("not_found", SHARED_FILE_NOT_FOUND);

  router.openapi(
    createRoute({
      method: "get",
      path: "/shared/{token}",
      tags,
      security: [],
      summary: "Gastsicht eines Gast-Links: die eingefrorene Version, ohne Anmeldung",
      description: `Die Whitelist-DTO \`SharedAsset\`: Name und Typ des Assets, Ablauf des Links, Nummer der Version, die Hauptdatei (\`path\`, \`size\`, \`mime\`), die zugelassenen Renditions und, wo ausgelesen, Bildgröße oder Kennzahlen eines Modells. Nie: IDs, Projekt, Beschreibung, Tags, Status, Notiz, Ersteller, Herkunft, Prompts, Workflow, freie Metadaten, SHA-256, Kommentare, Etikett, weitere Dateien oder Versionen. \`Cache-Control: private, no-store\`. Ein Abruf merkt \`lastAccessedAt\` des Links (höchstens einmal pro Minute); Dateien und Renditions tun das nicht.\n\n${COMMON}\n\n${FILES_RULE}`,
      request: { params: TokenParam },
      responses: {
        200: json(SharedAssetSchema, "Gastsicht"),
        401: errorResponse("Ungültiges Bearer-Token mitgeschickt"),
        404: linkInvalid(),
      },
    }),
    (c) => {
      const now = new Date();
      const link = resolve(c, c.req.valid("param").token, now);
      const view = getSharedView(db, link);
      if (!view) throw resolveFailed(c);
      touchShareLink(db, link.id, now);
      return c.json(toSharedAssetDto(view), 200);
    },
  );

  // Pfade dürfen `/` enthalten (`textures/hull.png`), daher eigene Route statt createRoute (wie die interne Datei-Route).
  // Das Token steht im Pfad, damit ein `.gltf` seine relativen Adressen unter derselben Basis auflöst.
  router.get("/shared/:token/files/:path{.+}", async (c) => {
    const link = resolve(c, c.req.param("token"), new Date());
    const path = c.req.param("path");
    const file = sharedFile(db, link, path);
    if (!file) throw fileNotFound();
    return serveBlob(c, blobs, file, path.split("/").at(-1), GUEST_FILE);
  });
  router.openAPIRegistry.registerPath({
    method: "get",
    path: "/shared/{token}/files/{path}",
    tags,
    security: [],
    summary:
      "Zugelassene Datei eines Gast-Links nach Pfad (Range, ETag); `path` darf `/` enthalten",
    description: `Wie die interne Datei-Route (Range, ETag, 304, 416, CSP \`sandbox\`, \`nosniff\`, CORP \`same-origin\`, aktive Typen wie HTML und SVG als Anhang), aber \`Cache-Control: private, no-cache\`: Jeder Abruf geht durch die Linkprüfung, auch 304 und \`HEAD\`.\n\n${COMMON}\n\n${FILES_RULE}`,
    request: {
      params: TokenParam.extend({
        path: z.string().openapi({ param: { name: "path", in: "path" } }),
      }),
    },
    responses: fileResponses,
  });

  router.openapi(
    createRoute({
      method: "get",
      path: "/shared/{token}/renditions/{kind}",
      tags,
      security: [],
      summary: "Zugelassene Rendition eines Gast-Links nach Art (Range, ETag), nie nach SHA-256",
      description: `Renditions nach Art (${SHARED_RENDITION_KINDS.map((k) => `\`${k}\``).join(", ")}), Header wie bei den Dateien (\`Cache-Control: private, no-cache\`).\n\n${COMMON}\n\n${FILES_RULE}`,
      request: {
        params: TokenParam.extend({
          kind: z.string().openapi({ param: { name: "kind", in: "path" } }),
        }),
      },
      responses: fileResponses,
    }),
    async (c) => {
      const { token, kind } = c.req.valid("param");
      const link = resolve(c, token, new Date());
      const rendition = sharedRendition(db, link, kind);
      if (!rendition) throw fileNotFound();
      return serveBlob(c, blobs, rendition, undefined, GUEST_FILE);
    },
  );

  /** Gültiger Link, aber Asset, Version oder Hauptdatei fehlen (kaputte Daten): antworten wie ein ungültiger Link. */
  function resolveFailed(c: Context<Env>) {
    markSuspicious(c, "share_link_invalid");
    return new DomainError("not_found", SHARED_LINK_INVALID);
  }

  return router;
}
