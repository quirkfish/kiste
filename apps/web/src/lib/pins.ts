// Verortete Kommentare als Marker (F-53, ADR 0013): welche Threads eine Stelle haben, wie sie nummeriert sind und
// welche Punkte früherer Versionen als Geister auf der angezeigten stehen. Ohne DOM; die Anzeige liegt unter
// `components/pins/`. Nur Typen kommen aus dem Kern (`import type`): Zod gehört nicht in das Bündel der Seite.
import type { Comment } from "@kiste/api";
import type { TFunction } from "i18next";
import type { Thread } from "@/lib/comments";

export type Anchor = NonNullable<Comment["anchor"]>;
export type PointAnchor = Extract<Anchor, { kind: "point" }>;
export type LinesAnchor = Extract<Anchor, { kind: "lines" }>;
export type SurfaceAnchor = Extract<Anchor, { kind: "surface" }>;

/** Ein verorteter Thread mit seiner Nummer: je Version von 1 an, in der Reihenfolge der Threads. */
export type Pin = { thread: Thread; anchor: Anchor; number: number };

/**
 * Die Arten von Ankern, die die Oberfläche als Marker zeigt und nummeriert. `rect` und `time` haben noch keine
 * Bedienung (Audio und Video kommen mit M6) und würden Lücken in die Nummern reißen.
 */
const MARKED: readonly Anchor["kind"][] = ["point", "lines", "surface"];

/** Die verorteten Threads, nummeriert je Version (die Nummer eines Markers und seines Threads im Panel). */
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
 * Die Punkte früherer Versionen, die auf `shown` als Geisterpunkte erscheinen (ADR 0013): offene und die erst in
 * dieser Version erledigten, bis jemand den Thread bestätigt. Ob die Stelle noch dieselbe ist, entscheidet der
 * Mensch. Nur Bildpunkte: Eine Zeilennummer sagt in der nächsten Fassung eines Textes nichts mehr.
 */
export const ghostsOf = (pins: readonly Pin[], shown: number): Pin[] =>
  pins.filter(({ anchor, thread: { root } }) => {
    if (anchor.kind !== "point" || root.version >= shown) return false;
    return root.state === "open" || (root.state === "resolved" && root.resolvedInVersion === shown);
  });

/**
 * Der Anfang eines Kommentars als einzeiliger Text, ohne Markdown-Zeichen und auf `max` Zeichen gekürzt: der Name
 * eines Markers für Screenreader, die sonst nur eine Zahl läsen.
 */
export function excerpt(body: string, max = 60): string {
  const text = body
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1") // Link und Bild: ihr Text
    .replace(/[`*~]+/g, "") // Betonung und Code
    .replace(/^(?:\s*(?:#{1,6}|>|[-+]|\d+\.)\s+)+/gm, "") // Überschrift, Zitat, Liste (auch ineinander)
    .replace(/\s+/g, " ")
    .trim();
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
}

/** `x 0,61 · y 0,56`: der Ort eines Punktes für Menschen, die Zahlen in der Schreibweise der Sprache. */
export function pointText({ x, y }: Pick<PointAnchor, "x" | "y">, locale?: string) {
  const number = new Intl.NumberFormat(locale, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  return `x ${number.format(x)} · y ${number.format(y)}`;
}

/**
 * `Hull_Aft · x 1,24 y 0,31 z −0,40 m`: der Ort auf der Oberfläche eines Modells für Menschen, Meter auf zwei Stellen in der
 * Schreibweise der Sprache, ohne Tausendertrennung und mit echtem Minuszeichen. Ohne Knoten stehen nur die Meter da.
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
  // Vorher runden: Aus −0,001 würde sonst „−0,00“.
  const [x, y, z] = position.map((value) =>
    number.format(Math.round(value * 100) / 100 + 0).replace("-", "−"),
  );
  const meters = `x ${x} y ${y} z ${z} m`;
  return node ? `${node} · ${meters}` : meters;
}

/** Von und bis eines Zeilen-Ankers; bei einer Zeile ist `to` gleich `from`. */
export const lineSpan = ({ from, to }: LinesAnchor) => ({ from, to: to ?? from });

/** Wovon ein Marker spricht: „Punkt 1“ oder „Zeilen 12–14“. */
export function pinPlace(t: TFunction, { anchor, number }: Pick<Pin, "anchor" | "number">) {
  if (anchor.kind !== "lines") return t("pins.point", { number });
  const { from, to } = lineSpan(anchor);
  return t("pins.lines", { count: to - from + 1, from, to });
}

/**
 * Der Name eines Markers: Ort, Zustand und der Anfang des Kommentars, damit Screenreader nicht nur eine Zahl lesen.
 * Ein Geisterpunkt (`ghost`) nennt dazu die Version, aus der er stammt.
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
 * Der Ort für Menschen: die Koordinaten eines Punktes (`x 0,61 · y 0,56`), die Zeilen („Zeilen 12–14“) oder Knoten und
 * Meter am Modell (`Hull_Aft · x 1,24 y 0,31 z −0,40 m`).
 */
export function anchorWhere(t: TFunction, anchor: Anchor, locale?: string) {
  if (anchor.kind === "point") return pointText(anchor, locale);
  if (anchor.kind === "surface") return surfaceText(anchor, locale);
  return anchor.kind === "lines" ? pinPlace(t, { anchor, number: 0 }) : "";
}
