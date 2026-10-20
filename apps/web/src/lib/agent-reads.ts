// Was der Agent liest (F-25, ADR 0014): `kiste feedback` und `list_open_feedback` zeigen ihm den Ausgang eines Laufs und
// die offenen Threads an der neuen Version. Die Vorschau in der Entscheidung baut denselben Text wie `describeOutcome`
// und `describeThread` in `packages/cli/src/commands/feedback.ts` (daher englisch, wie die CLI), nur ohne Zeit, Link und
// Kennung, die erst der Server vergibt. Reine Texte ohne React.
import { OUTCOME_REASONS, type OutcomeReason, type SetOutcomeKind } from "@kiste/core";
import type { Anchor } from "@/lib/pins";

const KINDS: Record<SetOutcomeKind, string> = { refine: "new run", none: "none fits" };

/** Die Gründe, wie die CLI sie nennt. */
const REASON_TEXT: Record<OutcomeReason, string> = {
  proportions: "proportions",
  style: "style",
  detail: "level of detail",
  prompt: "prompt misunderstood",
  technical: "technical problems",
};

/** Jede Zeile des Texts eingerückt, auch nach Zeilenumbrüchen; leere Zeilen bleiben leer. */
const indent = (text: string, prefix: string) =>
  text
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((line) => `${prefix}${line}`.trimEnd());

/** Eine Zahl mit höchstens drei Nachkommastellen und ohne überflüssige Nullen (`0.609375` wird `0.609`). */
const decimal = (value: number) => String(Number(value.toFixed(3)));

/**
 * Wohin ein Kommentar zeigt, in einer Zeile wie in `kiste feedback` (`formatAnchor`): `x 0.61 · y 0.56`, `lines 12-14`,
 * `node Hull_Aft · x 1.24 y 0.31 z -0.4 m`. Mit Punkt als Dezimalzeichen, in jeder Sprache der Oberfläche.
 */
export function whereText(anchor: Anchor): string {
  switch (anchor.kind) {
    case "point":
      return `x ${decimal(anchor.x)} · y ${decimal(anchor.y)}`;
    case "lines":
      return anchor.to === undefined || anchor.to === anchor.from
        ? `line ${anchor.from}`
        : `lines ${anchor.from}-${anchor.to}`;
    case "surface": {
      const [x, y, z] = anchor.position.map(decimal);
      const position = `x ${x} y ${y} z ${z} m`;
      return anchor.node === undefined ? position : `node ${anchor.node} · ${position}`;
    }
    default:
      return JSON.stringify(anchor);
  }
}

/**
 * Der Ausgang eines Laufs („Neuer Lauf“ mit den Favoriten als Basis, „Keiner passt“) als Zeilen. Gründe stehen in der
 * Reihenfolge der festen Liste, jeder einmal; was leer ist, fehlt.
 */
export function readsOutcome(
  by: string,
  outcome: {
    kind: SetOutcomeKind;
    basis: readonly number[];
    reasons: readonly OutcomeReason[];
    note: string;
  },
): string[] {
  const basis = outcome.basis.map((number) => `#${number}`).join(" ");
  const reasons = OUTCOME_REASONS.filter((reason) => outcome.reasons.includes(reason)).map(
    (reason) => REASON_TEXT[reason],
  );
  return [
    `Run decision: ${KINDS[outcome.kind]}, by @${by}`,
    ...(basis ? [`  Basis: ${basis}`] : []),
    ...(reasons.length > 0 ? [`  Reasons: ${reasons.join(", ")}`] : []),
    ...(outcome.note.trim() === "" ? [] : ["  Note:", ...indent(outcome.note, "    ")]),
  ];
}

/** Die Threads, die „Übernehmen & verbessern“ an der neuen Version (`version`) anlegt: einer je Punkt. */
export function readsThreads(
  by: string,
  version: number,
  points: readonly { anchor: Anchor; text: string }[],
): string[] {
  return points.flatMap((point) => [
    `Thread  v${version}  (yours)`,
    `  Location: ${whereText(point.anchor)}`,
    `  @${by}:`,
    ...indent(point.text, "    "),
  ]);
}

/** Die Zeile der Sichtung, die nach der Übernahme das Ziel nennt (`target`: `projekt/asset v1`). */
export function readsPromote(number: number, target: string): string[] {
  return ["CANDIDATE  MARK      PROMOTED TO", `${`#${number}`.padEnd(11)}favorite  ${target}`];
}
