// Das Ziel einer Übernahme (F-22): neues Asset mit Namen oder neue Version eines bestehenden Assets, und was daraus
// für die Anfrage folgt. Der Dialog im Raster und die Entscheidung im Finale teilen es. Ohne React.
import type { components } from "@kiste/api";
import { slugify } from "@kiste/core";

/**
 * Laufangabe am Ende eines Namens (#117): `, Lauf 1`, ` Lauf 1`, ` Run 1`, auch nach Strich oder Doppelpunkt und in
 * Klammern. „Lauf“ und „Run“ müssen ein eigenes Wort sein und eine Nummer haben (`Anchor Run`, `Laufwerk 3` bleiben).
 */
const RUN_SUFFIX = /(?:\s*[,;:–—-]\s*|\s+)?[([]?(?<![\p{L}\p{N}])(?:lauf|run)\s+\d+\s*[)\]]?\s*$/iu;

/**
 * Der Name, den die Übernahme eines Kandidaten vorschlägt: der des Sets ohne angehängte Laufangabe („Anker, Lauf 1“ wird
 * „Anker“). Ob etwas eine Laufangabe ist, lässt sich nur heuristisch sagen; bliebe nichts übrig, gilt der Name, wie er ist.
 */
export function suggestName(setName: string): string {
  const name = setName.trim();
  return name.replace(RUN_SUFFIX, "").trim() || name;
}

/**
 * Das gewählte Ziel für neue Versionen; der Name bleibt zu sehen, auch wenn eine neue Suche es nicht mehr findet. `ref`
 * (`projekt/asset`) und die aktuelle Version brauchen nur die Vorschau dessen, was der Agent liest.
 */
export type PromoteTarget = {
  id: string;
  name: string;
  ref?: string;
  currentVersion?: number | null;
};

/** Was jemand für die Übernahme gewählt hat: ein neues Asset (`name`) oder eine neue Version von `target`. */
export type PromoteChoice = {
  mode: "new-asset" | "new-version";
  name: string;
  target?: PromoteTarget;
};

/** Die Wahl, mit der die Übernahme beginnt: ein neues Asset mit dem Namen des Sets ohne Laufangabe (`suggestName`). */
export const initialChoice = (setName: string): PromoteChoice => ({
  mode: "new-asset",
  name: suggestName(setName),
});

/** Lässt sich mit dieser Wahl übernehmen? Ein neues Asset braucht einen Namen, eine neue Version ein Ziel. */
export const canPromote = (choice: PromoteChoice) =>
  choice.mode === "new-asset" ? choice.name.trim() !== "" : choice.target !== undefined;

/** Die Anfrage zum Übernehmen der Kandidaten `ids` (in dieser Reihenfolge werden sie Versionen) mit dieser Wahl. */
export function promoteBody(
  choice: PromoteChoice,
  ids: readonly string[],
): components["schemas"]["CandidatesPromote"] {
  return {
    ids: [...ids],
    target:
      choice.mode === "new-asset"
        ? { kind: "new-asset", name: choice.name.trim() }
        : { kind: "new-version", assetId: choice.target?.id ?? "" },
  };
}

/**
 * Wohin die Übernahme führt, wie die Sichtung des Agenten es nennt: `projekt/asset v1`. Bei einem neuen Asset folgt die Ref
 * dem Namen (`slugify`; gibt es den Slug schon, hängt der Server eine Zahl an), bei einer neuen Version ist es die des Ziels
 * mit der nächsten Nummer. Ohne Name oder Ziel `undefined`.
 */
export function promoteTarget(
  choice: PromoteChoice,
  project: string,
): { ref: string; version: number } | undefined {
  if (choice.mode === "new-asset") {
    // `slugify` macht aus einem leeren Namen „item“; ohne Namen gibt es kein Ziel.
    return choice.name.trim() === ""
      ? undefined
      : { ref: `${project}/${slugify(choice.name)}`, version: 1 };
  }
  const { target } = choice;
  return target && { ref: target.ref ?? target.name, version: (target.currentVersion ?? 0) + 1 };
}
