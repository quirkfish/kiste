// Anchored comments (F-53, ADR 0013): the shape of an anchor, its check against the version's file type and the
// conversion to pixels. An anchor belongs to the root comment and thus to the commented (immutable) version.
//
// Browser-safe like `index.ts`, but its own entry point (`@kiste/core/anchors`): Zod does not belong in what every page
// and the CLI load.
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

/** An anchor is at most this large as JSON (bytes). */
export const ANCHOR_MAX_BYTES = 2048;
/** Maximum length of the marked text (`lines.quote`) in characters. */
export const ANCHOR_QUOTE_MAX_LENGTH = 500;

/** Which kinds fit which file type; a model only as glTF, OBJ or STL (`checkAnchorTarget`). */
export const ANCHOR_KINDS_BY_TYPE: Record<AssetType, readonly AnchorKind[]> = {
  image: ["point", "rect"],
  video: ["point", "time"],
  audio: ["time"],
  text: ["lines"],
  model: ["surface"],
  other: [],
};

// Messages are predicates on the field name ("x must be between 0 and 1"): `anchorMessage` puts the path in front.
const wrong = (expected: string) => ({
  error: (issue: { input?: unknown }) =>
    issue.input === undefined ? "is missing" : `must be ${expected}`,
});
const number = () => z.number(wrong("a number"));
const unit = () => number().min(0, "must be between 0 and 1").max(1, "must be between 0 and 1");
const seconds = () => number().min(0, "must not be negative");
const line = () =>
  z
    .number(wrong("an integer of at least 1"))
    .int("must be an integer of at least 1")
    .min(1, "must be an integer of at least 1");
// No `z.tuple`: openapi-fetch turns tuples of the schemas into arrays (`Readable`), and the response types would no
// longer match the client's named schemas (`Comment`, `FeedbackThread`).
const vec3 = (description: string) => {
  const three = "must consist of three numbers [x, y, z]";
  return z.array(number(), { error: three }).length(3, three).describe(description);
};
const text = (max?: number) => {
  const base = z.string(wrong("a text")).min(1, "must not be empty");
  return max === undefined ? base : base.max(max, `must have at most ${max} characters`);
};

/** Shared: the file the anchor refers to. */
const on = text()
  .optional()
  .describe(
    `Kind of the rendition the anchor refers to (such as \`${PREVIEW_GLB_KIND}\`); if omitted the main file, for 3D without a glTF main file (e.g. \`.blend\`) \`${PREVIEW_GLB_KIND}\``,
  );
/** `to` not before `from`. */
const ordered = (a: { from: number; to?: number }) => a.to === undefined || a.to >= a.from;
const notBefore = { message: "must not be before from", path: ["to"] };

const point = z
  .object({
    kind: z.literal("point"),
    x: unit().describe("From the left, 0–1"),
    y: unit().describe("From the top, 0–1"),
    t: seconds().optional().describe("Video only: time in seconds"),
    on,
  })
  .strict();
const rect = z
  .object({
    kind: z.literal("rect"),
    x: unit().describe("Left edge from the left, 0–1"),
    y: unit().describe("Top edge from the top, 0–1"),
    w: unit().describe("Width, 0–1"),
    h: unit().describe("Height, 0–1"),
    on,
  })
  .strict();
const time = z
  .object({
    kind: z.literal("time"),
    from: seconds().describe("Start in seconds"),
    to: seconds().optional().describe("End in seconds, not before `from`"),
    on,
  })
  .strict()
  .refine(ordered, notBefore);
const lines = z
  .object({
    kind: z.literal("lines"),
    from: line().describe("First line, 1-based"),
    to: line().optional().describe("Last line, not before `from`"),
    quote: text(ANCHOR_QUOTE_MAX_LENGTH).optional().describe("The marked text"),
    on,
  })
  .strict()
  .refine(ordered, notBefore);
const surface = z
  .object({
    kind: z.literal("surface"),
    position: vec3("Point on the surface [x, y, z] in meters (glTF axes, Y up)"),
    normal: vec3("Surface normal [x, y, z]").optional(),
    node: text().optional().describe("Name of the glTF node, such as the object from Blender"),
    camera: z
      .object({
        position: vec3("Position of the camera in meters"),
        target: vec3("Look-at target of the camera in meters"),
        fov: number()
          .gt(0, "must be between 0 and 180 degrees")
          .lt(180, "must be between 0 and 180 degrees")
          .describe("Vertical field of view in degrees"),
      })
      .strict()
      .describe("The view the anchor was set from"),
    on,
  })
  .strict();

const encoder = new TextEncoder();

/** An anchor by kind (`kind`); Zod is the single source: OpenAPI and the client are generated from it. */
export const AnchorSchema = z
  .discriminatedUnion("kind", [point, rect, time, lines, surface], {
    error: `kind must be ${ANCHOR_KINDS.slice(0, -1).join(", ")} or ${ANCHOR_KINDS.at(-1)}`,
  })
  .refine((a) => encoder.encode(JSON.stringify(a)).length <= ANCHOR_MAX_BYTES, {
    message: `Anchor is larger than ${ANCHOR_MAX_BYTES / 1024} KiB`,
  });
export type Anchor = z.infer<typeof AnchorSchema>;

/** An anchor in pixels of the main file, like `Comment.anchorPx`: `point` without, `rect` with width and height. */
export type AnchorPx = { x: number; y: number; w?: number; h?: number };

type Issue = { code: string; path: PropertyKey[]; message: string; keys?: string[] };

/** The message for errors of `AnchorSchema`, for humans and agents; `path` is relative to the anchor. */
export function anchorMessage(issues: readonly Issue[]): string {
  const parts = issues.map(({ code, path, message, keys }) => {
    const what = code === "unrecognized_keys" ? `does not know ${keys?.join(", ")}` : message;
    return [path.map(String).join("."), what].filter(Boolean).join(" ");
  });
  return `Invalid anchor: ${parts.join("; ")}`;
}

/** Checks shape and values of an anchor (e.g. from a request); `invalid` with the reason `anchor_invalid`. */
export function parseAnchor(value: unknown): Anchor {
  const result = AnchorSchema.safeParse(value);
  if (result.success) return result.data;
  throw new DomainError("invalid", anchorMessage(result.error.issues), "anchor_invalid");
}

/** What the check needs to know about the version: main file and renditions with the MIME type of their file. */
export type AnchorVersion = {
  main: { path: string; mime: string };
  renditions: readonly { kind: string; mime: string }[];
};

/**
 * File type for anchors: like `deriveAssetType`, but a model only as glTF, OBJ or STL (`isViewableModel`), because only
 * those are shown directly by the 3D viewer.
 */
function anchorFileType(file: { path: string; mime: string }): AssetType {
  const type = deriveAssetType(file.mime, file.path);
  return type === "model" && !isViewableModel(file) ? "other" : type;
}

/**
 * Does the anchor fit the version? Its kind must fit the file type, `on` must point to an existing rendition, and `t`
 * exists only for video. Without `on` the main file counts, for `surface` without a directly shown main file (glTF, OBJ,
 * STL; e.g. for `.blend`) the rendition `preview-glb`. Lines and times are not checked against the content: it is not
 * in the database.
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
          ? `An anchor of kind "surface" needs a glTF (.glb, .gltf), OBJ or STL main file or the rendition ${PREVIEW_GLB_KIND}; ${main.path} has neither`
          : `The version has no rendition "${name}"`,
      );
    }
    label = `Rendition ${name}`;
    // The preview is a glTF, even if the uploader named no matching MIME type.
    type = name === PREVIEW_GLB_KIND ? "model" : anchorFileType({ path: "", mime: rendition.mime });
  }
  const allowed = ANCHOR_KINDS_BY_TYPE[type];
  if (!allowed.includes(anchor.kind)) {
    throw refuse(
      `An anchor of kind "${anchor.kind}" does not fit ${label} (${type}); ${allowed.length > 0 ? `allowed there: ${allowed.join(", ")}` : "there are no anchors for this file type"}`,
    );
  }
  if (anchor.kind === "point" && anchor.t !== undefined && type !== "video") {
    throw refuse(`The time t (seconds) exists only for video, not for ${label} (${type})`);
  }
}

/**
 * The anchor in pixels of the main file, rounded; `point` and `rect` on an image of known size, otherwise `null`. An
 * anchor on a rendition (`on`) has none: the version does not know its size. A point on the edge lies on the last pixel
 * (width − 1).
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
