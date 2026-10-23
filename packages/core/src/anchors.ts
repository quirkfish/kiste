// Verortete Kommentare (F-53, ADR 0013): die Form eines Ankers, seine Prüfung gegen den Dateityp der Version und die
// Umrechnung in Pixel. Ein Anker gehört zum Wurzelkommentar und damit zur kommentierten (unveränderlichen) Version.
//
// Browserfest wie `index.ts`, aber ein eigener Einstieg (`@kiste/core/anchors`): Zod gehört nicht in das, was jede Seite
// und die CLI laden.
import { z } from "zod";
import {
  type AssetType,
  DomainError,
  deriveAssetType,
  isViewableModel,
  PREVIEW_GLB_KIND,
} from "./index.ts";

export const ANCHOR_KINDS = ["point", "rect", "time", "lines", "surface"] as const;
export type AnchorKind = (typeof ANCHOR_KINDS)[number];

/** Ein Anker ist als JSON höchstens so groß (Bytes). */
export const ANCHOR_MAX_BYTES = 2048;
/** Höchstlänge des markierten Texts (`lines.quote`) in Zeichen. */
export const ANCHOR_QUOTE_MAX_LENGTH = 500;

/** Welche Arten zu welchem Dateityp passen; ein Modell nur als glTF, OBJ oder STL (`checkAnchorTarget`). */
export const ANCHOR_KINDS_BY_TYPE: Record<AssetType, readonly AnchorKind[]> = {
  image: ["point", "rect"],
  video: ["point", "time"],
  audio: ["time"],
  text: ["lines"],
  model: ["surface"],
  other: [],
};

// Meldungen sind Prädikate zum Feldnamen („x muss zwischen 0 und 1 liegen“): `anchorMessage` setzt den Pfad davor.
const wrong = (expected: string) => ({
  error: (issue: { input?: unknown }) =>
    issue.input === undefined ? "fehlt" : `muss ${expected} sein`,
});
const number = () => z.number(wrong("eine Zahl"));
const unit = () =>
  number().min(0, "muss zwischen 0 und 1 liegen").max(1, "muss zwischen 0 und 1 liegen");
const seconds = () => number().min(0, "darf nicht negativ sein");
const line = () =>
  z
    .number(wrong("eine ganze Zahl ab 1"))
    .int("muss eine ganze Zahl ab 1 sein")
    .min(1, "muss eine ganze Zahl ab 1 sein");
// Kein `z.tuple`: openapi-fetch macht aus Tupeln der Schemas Arrays (`Readable`), und die Typen der Antworten passten
// nicht mehr zu den benannten Schemas (`Comment`, `FeedbackThread`) des Clients.
const vec3 = (description: string) => {
  const three = "muss aus drei Zahlen [x, y, z] bestehen";
  return z.array(number(), { error: three }).length(3, three).describe(description);
};
const text = (max?: number) => {
  const base = z.string(wrong("Text")).min(1, "darf nicht leer sein");
  return max === undefined ? base : base.max(max, `darf höchstens ${max} Zeichen haben`);
};

/** Gemeinsam: die Datei, auf die sich der Anker bezieht. */
const on = text()
  .optional()
  .describe(
    `Art der Rendition, auf die sich der Anker bezieht (etwa \`${PREVIEW_GLB_KIND}\`); ohne Angabe die Hauptdatei, bei 3D ohne glTF-Hauptdatei (z. B. \`.blend\`) \`${PREVIEW_GLB_KIND}\``,
  );
/** `to` nicht vor `from`. */
const ordered = (a: { from: number; to?: number }) => a.to === undefined || a.to >= a.from;
const notBefore = { message: "darf nicht vor from liegen", path: ["to"] };

const point = z
  .object({
    kind: z.literal("point"),
    x: unit().describe("Von links, 0–1"),
    y: unit().describe("Von oben, 0–1"),
    t: seconds().optional().describe("Nur bei Video: Zeit in Sekunden"),
    on,
  })
  .strict();
const rect = z
  .object({
    kind: z.literal("rect"),
    x: unit().describe("Linke Kante von links, 0–1"),
    y: unit().describe("Obere Kante von oben, 0–1"),
    w: unit().describe("Breite, 0–1"),
    h: unit().describe("Höhe, 0–1"),
    on,
  })
  .strict();
const time = z
  .object({
    kind: z.literal("time"),
    from: seconds().describe("Beginn in Sekunden"),
    to: seconds().optional().describe("Ende in Sekunden, nicht vor `from`"),
    on,
  })
  .strict()
  .refine(ordered, notBefore);
const lines = z
  .object({
    kind: z.literal("lines"),
    from: line().describe("Erste Zeile, 1-basiert"),
    to: line().optional().describe("Letzte Zeile, nicht vor `from`"),
    quote: text(ANCHOR_QUOTE_MAX_LENGTH).optional().describe("Der markierte Text"),
    on,
  })
  .strict()
  .refine(ordered, notBefore);
const surface = z
  .object({
    kind: z.literal("surface"),
    position: vec3("Punkt auf der Oberfläche [x, y, z] in Metern (glTF-Achsen, Y oben)"),
    normal: vec3("Oberflächennormale [x, y, z]").optional(),
    node: text().optional().describe("Name des glTF-Knotens, etwa des Objekts aus Blender"),
    camera: z
      .object({
        position: vec3("Position der Kamera in Metern"),
        target: vec3("Blickziel der Kamera in Metern"),
        fov: number()
          .gt(0, "muss zwischen 0 und 180 Grad liegen")
          .lt(180, "muss zwischen 0 und 180 Grad liegen")
          .describe("Vertikaler Öffnungswinkel in Grad"),
      })
      .strict()
      .describe("Die Ansicht, aus der der Anker gesetzt wurde"),
    on,
  })
  .strict();

const encoder = new TextEncoder();

/** Ein Anker nach Art (`kind`); Zod ist die einzige Quelle: OpenAPI und Client entstehen daraus. */
export const AnchorSchema = z
  .discriminatedUnion("kind", [point, rect, time, lines, surface], {
    error: `kind muss ${ANCHOR_KINDS.slice(0, -1).join(", ")} oder ${ANCHOR_KINDS.at(-1)} sein`,
  })
  .refine((a) => encoder.encode(JSON.stringify(a)).length <= ANCHOR_MAX_BYTES, {
    message: `Anker ist größer als ${ANCHOR_MAX_BYTES / 1024} KiB`,
  });
export type Anchor = z.infer<typeof AnchorSchema>;

/** Ein Anker in Pixeln der Hauptdatei, wie `Comment.anchorPx`: `point` ohne, `rect` mit Breite und Höhe. */
export type AnchorPx = { x: number; y: number; w?: number; h?: number };

type Issue = { code: string; path: PropertyKey[]; message: string; keys?: string[] };

/** Die Meldung zu den Fehlern von `AnchorSchema`, für Menschen und Agenten; `path` ist relativ zum Anker. */
export function anchorMessage(issues: readonly Issue[]): string {
  const parts = issues.map(({ code, path, message, keys }) => {
    const what = code === "unrecognized_keys" ? `kennt ${keys?.join(", ")} nicht` : message;
    return [path.map(String).join("."), what].filter(Boolean).join(" ");
  });
  return `Ungültiger Anker: ${parts.join("; ")}`;
}

/** Prüft Form und Werte eines Ankers (z. B. aus einer Anfrage); `invalid` mit dem Grund `anchor_invalid`. */
export function parseAnchor(value: unknown): Anchor {
  const result = AnchorSchema.safeParse(value);
  if (result.success) return result.data;
  throw new DomainError("invalid", anchorMessage(result.error.issues), "anchor_invalid");
}

/** Was die Prüfung von der Version wissen muss: Hauptdatei und Renditions mit dem MIME-Typ ihrer Datei. */
export type AnchorVersion = {
  main: { path: string; mime: string };
  renditions: readonly { kind: string; mime: string }[];
};

/**
 * Dateityp für Anker: wie `deriveAssetType`, aber ein Modell nur als glTF, OBJ oder STL (`isViewableModel`), denn nur die
 * zeigt der 3D-Viewer direkt.
 */
function anchorFileType(file: { path: string; mime: string }): AssetType {
  const type = deriveAssetType(file.mime, file.path);
  return type === "model" && !isViewableModel(file) ? "other" : type;
}

/**
 * Passt der Anker zur Version? Seine Art muss zum Dateityp passen, `on` auf eine vorhandene Rendition zeigen, und `t`
 * gibt es nur bei Video. Ohne `on` zählt die Hauptdatei, bei `surface` ohne direkt gezeigte Hauptdatei (glTF, OBJ, STL;
 * z. B. bei `.blend`) die Rendition `preview-glb`. Zeilen und Zeiten werden nicht gegen den Inhalt geprüft: Er liegt nicht in der Datenbank.
 */
export function checkAnchorTarget(anchor: Anchor, version: AnchorVersion) {
  const refuse = (message: string) => new DomainError("invalid", message, "anchor_invalid");
  const { main } = version;
  const name =
    anchor.on ??
    (anchor.kind === "surface" && !isViewableModel(main) ? PREVIEW_GLB_KIND : undefined);
  let label = main.path;
  let type = anchorFileType(main);
  if (name !== undefined) {
    const rendition = version.renditions.find((r) => r.kind === name);
    if (!rendition) {
      throw refuse(
        anchor.on === undefined
          ? `Ein Anker der Art „surface“ braucht ein glTF (.glb, .gltf), OBJ oder STL als Hauptdatei oder die Rendition ${PREVIEW_GLB_KIND}; ${main.path} hat keine`
          : `Die Version hat keine Rendition „${name}“`,
      );
    }
    label = `Rendition ${name}`;
    // Die Vorschau ist ein glTF, auch wenn der Uploader keinen passenden MIME-Typ nannte.
    type = name === PREVIEW_GLB_KIND ? "model" : anchorFileType({ path: "", mime: rendition.mime });
  }
  const allowed = ANCHOR_KINDS_BY_TYPE[type];
  if (!allowed.includes(anchor.kind)) {
    throw refuse(
      `Ein Anker der Art „${anchor.kind}“ passt nicht zu ${label} (${type}); ${allowed.length > 0 ? `dort gelten: ${allowed.join(", ")}` : "für diesen Dateityp gibt es keine Anker"}`,
    );
  }
  if (anchor.kind === "point" && anchor.t !== undefined && type !== "video") {
    throw refuse(`Die Zeit t (Sekunden) gibt es nur bei Video, nicht bei ${label} (${type})`);
  }
}

/**
 * Der Anker in Pixeln der Hauptdatei, gerundet; `point` und `rect` auf einem Bild bekannter Größe, sonst `null`. Ein
 * Anker auf einer Rendition (`on`) hat keine: Ihre Größe kennt die Version nicht. Ein Punkt am Rand liegt auf dem
 * letzten Pixel (Breite − 1).
 */
export function anchorPixels(
  anchor: Anchor,
  size: { width: number; height: number } | null,
): AnchorPx | null {
  if (!size || anchor.on !== undefined) return null;
  const at = (value: number, extent: number) => Math.min(Math.round(value * extent), extent - 1);
  if (anchor.kind === "point") return { x: at(anchor.x, size.width), y: at(anchor.y, size.height) };
  if (anchor.kind === "rect") {
    return {
      x: at(anchor.x, size.width),
      y: at(anchor.y, size.height),
      w: Math.round(anchor.w * size.width),
      h: Math.round(anchor.h * size.height),
    };
  }
  return null;
}
