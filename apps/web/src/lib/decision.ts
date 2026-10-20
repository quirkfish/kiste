// Die Entscheidung über einen Lauf (F-25, F-26, ADR 0014): welche vier Wege es gibt, was einen daran hindert, und was die
// Anfrage „Ausgang“ aus der Eingabe macht. Ohne React.
import type { Candidate, components } from "@kiste/api";
import { OUTCOME_REASONS, type OutcomeReason, type SetOutcomeKind } from "@kiste/core";
import { canPromote, type PromoteChoice } from "@/lib/promote";

/**
 * Die vier Wege (Finale): **Übernehmen**, **Übernehmen & verbessern** (die Punkte gehen als Feedback an die neue Version),
 * **Neuer Lauf** (Richtung aus den Favoriten) und **Keiner passt** (mit Gründen).
 */
export type DecisionKind = "promote" | "improve" | "refine" | "none";
export const DECISIONS: readonly DecisionKind[] = ["promote", "improve", "refine", "none"];

/** Was noch fehlt, bevor eine Entscheidung abgeschickt werden kann: der Beste, ein anderer Kandidat, ein Ziel, ein Punkt. */
export type Blocker = "best" | "promoted" | "target" | "points";

/**
 * Das Erste, was die Entscheidung `kind` noch hindert, oder `undefined`, wenn sie bereit ist. Übernehmen braucht den
 * Besten (der noch nicht übernommen ist) und ein Ziel, Verbessern dazu mindestens einen Punkt (ohne wäre es Übernehmen);
 * Neuer Lauf und Keiner passt brauchen nichts davon.
 */
export function blocker(
  kind: DecisionKind,
  input: { best?: Candidate; choice: PromoteChoice; points: number },
): Blocker | undefined {
  if (kind === "refine" || kind === "none") return undefined;
  if (!input.best) return "best";
  if (input.best.promoted !== null) return "promoted";
  if (!canPromote(input.choice)) return "target";
  if (kind === "improve" && input.points === 0) return "points";
  return undefined;
}

/** Was jemand zum Ausgang eines Laufs eingegeben hat: Gründe aus der festen Liste, Notiz und ob die offenen Kandidaten fallen. */
export type OutcomeDraft = { reasons: OutcomeReason[]; note: string; rejectAll: boolean };

/** Der Anfang einer Eingabe: ohne Gründe und Notiz; „Keiner passt“ verwirft die offenen Kandidaten vorangekreuzt (Entscheidung Rainer). */
export const newDraft = (kind: SetOutcomeKind): OutcomeDraft => ({
  reasons: [],
  note: "",
  rejectAll: kind === "none",
});

/**
 * Die Anfrage zum Ausgang (`PUT …/outcome`): Gründe in der Reihenfolge der festen Liste, jeder einmal, die Notiz ohne Ränder.
 * Verworfen wird nur bei „Keiner passt“, wenn es angekreuzt ist und es offene Kandidaten gibt (`openCount`).
 */
export function outcomeInput(
  kind: SetOutcomeKind,
  draft: OutcomeDraft,
  openCount: number,
): components["schemas"]["SetOutcomeInput"] {
  return {
    outcome: kind,
    reasons: OUTCOME_REASONS.filter((reason) => draft.reasons.includes(reason)),
    note: draft.note.trim(),
    rejectAll: kind === "none" && draft.rejectAll && openCount > 0,
  };
}

/** Bestätigt diese Taste die Entscheidung? `⌘↵` am Mac, `Strg+↵` sonst; Enter allein gehört dem Feld, in dem man steht. */
export const isConfirmKey = (event: { key: string; metaKey: boolean; ctrlKey: boolean }) =>
  event.key === "Enter" && (event.metaKey || event.ctrlKey);
