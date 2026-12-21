// Anchored comments as markers (F-53, ADR 0013): which threads have a location, how they are numbered, and which points
// of earlier versions appear as ghosts on the one shown. No DOM; the display lives in `components/pins/`. Only types come
// from core (`import type`): Zod does not belong in the page bundle.
import type { Comment } from "@quirkfish/kiste-api";
import type { TFunction } from "i18next";
import type { Thread } from "@/lib/comments";

export type Anchor = NonNullable<Comment["anchor"]>;
export type PointAnchor = Extract<Anchor, { kind: "point" }>;
export type LinesAnchor = Extract<Anchor, { kind: "lines" }>;
export type SurfaceAnchor = Extract<Anchor, { kind: "surface" }>;

/** An anchored thread with its number: per version from 1, in the order of the threads. */
export type Pin = { thread: Thread; anchor: Anchor; number: number };

/**
 * The anchor kinds the UI shows and numbers as markers. `rect` and `time` have no UI yet (audio and video) and would tear
 * gaps into the numbers.
 */
const MARKED: readonly Anchor["kind"][] = ["point", "lines", "surface"];

/** The anchored threads, numbered per version (the number of a marker and of its thread in the panel). */
export function pinsOf(threads: readonly Thread[]): Pin[] {
  const counts = new Map<number, number>();
  return threads.flatMap((thread) => {
    const { anchor, version } = thread.root;
    if (!anchor || !MARKED.includes(anchor.kind)) return [];
    const number = (counts.get(version) ?? 0) + 1;
    counts.set(version, number);
    return [{ thread, anchor, number }];
  });
}

/**
 * The points of earlier versions that appear on `shown` as ghost points (ADR 0013): open ones and those resolved only in
 * this version, until someone confirms the thread. Whether the spot is still the same is for a human to decide. Image
 * points only: a line number says nothing anymore in the next revision of a text.
 */
export const ghostsOf = (pins: readonly Pin[], shown: number): Pin[] =>
  pins.filter(({ anchor, thread: { root } }) => {
    if (anchor.kind !== "point" || root.version >= shown) return false;
    return root.state === "open" || (root.state === "resolved" && root.resolvedInVersion === shown);
  });

/**
 * The beginning of a comment as single-line text, without Markdown characters and shortened to `max` characters: a
 * marker's accessible name, which screen readers would otherwise read as just a number.
 */
export function excerpt(body: string, max = 60): string {
  const text = body
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1") // link and image: their text
    .replace(/[`*~]+/g, "") // emphasis and code
    .replace(/^(?:\s*(?:#{1,6}|>|[-+]|\d+\.)\s+)+/gm, "") // heading, quote, list (also nested)
    .replace(/\s+/g, " ")
    .trim();
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
}

/** `x 0.61 · y 0.56`: a point's location for humans, the numbers in the language's notation. */
export function pointText({ x, y }: Pick<PointAnchor, "x" | "y">, locale?: string) {
  const number = new Intl.NumberFormat(locale, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  return `x ${number.format(x)} · y ${number.format(y)}`;
}

/**
 * `Hull_Aft · x 1.24 y 0.31 z −0.40 m`: the location on a model's surface for humans, metres to two places in the
 * language's notation, without thousands separators and with a real minus sign. Without a node only the metres appear.
 */
export function surfaceText(
  { position, node }: Pick<SurfaceAnchor, "position" | "node">,
  locale?: string,
) {
  const number = new Intl.NumberFormat(locale, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
    useGrouping: false,
  });
  // Round first: otherwise −0.001 would become "−0.00".
  const [x, y, z] = position.map((value) =>
    number.format(Math.round(value * 100) / 100 + 0).replace("-", "−"),
  );
  const meters = `x ${x} y ${y} z ${z} m`;
  return node ? `${node} · ${meters}` : meters;
}

/** From and to of a line anchor; for one line `to` equals `from`. */
export const lineSpan = ({ from, to }: LinesAnchor) => ({ from, to: to ?? from });

/** What a marker refers to: "Point 1" or "Lines 12–14". */
export function pinPlace(t: TFunction, { anchor, number }: Pick<Pin, "anchor" | "number">) {
  if (anchor.kind !== "lines") return t("pins.point", { number });
  const { from, to } = lineSpan(anchor);
  return t("pins.lines", { count: to - from + 1, from, to });
}

/**
 * A marker's name: location, state and the beginning of the comment, so screen readers do not just read a number. A
 * ghost point (`ghost`) also names the version it comes from.
 */
export function pinLabel(t: TFunction, pin: Pin, ghost = false) {
  const { root } = pin.thread;
  return t(ghost ? "pins.ghost" : "pins.marker", {
    place: pinPlace(t, pin),
    text: excerpt(root.body),
    version: root.version,
    context: root.state === "resolved" ? "resolved" : undefined,
  });
}

/**
 * The location for humans: a point's coordinates (`x 0.61 · y 0.56`), the lines ("Lines 12–14") or node and metres on
 * the model (`Hull_Aft · x 1.24 y 0.31 z −0.40 m`).
 */
export function anchorWhere(t: TFunction, anchor: Anchor, locale?: string) {
  if (anchor.kind === "point") return pointText(anchor, locale);
  if (anchor.kind === "surface") return surfaceText(anchor, locale);
  return anchor.kind === "lines" ? pinPlace(t, { anchor, number: 0 }) : "";
}
