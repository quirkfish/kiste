// Die Urteile der Besetzung (ADR 0025, Abschnitt 3, #351): Passt, Nehmen, Keiner passt (Kommentieren ist ein gewöhnlicher
// Kommentar, siehe `CommentDialog`). Hier steht nur, welche Anfrage ein Urteil für einen Eintrag schickt und wo es angeboten
// wird; die Knöpfe der Zeile (`verdict-actions.tsx`) und der Durchgang (#352, Tastatur) rufen dieselben Funktionen.
//
// Alle Urteile gehen über den Rückhalt-Speicher (`lib/held-actions.ts`): 5 s, „Rückgängig“, Senden beim Verlassen der
// Seite. `verdictOn` nennt das Asset, über das geurteilt wird: Urteile über dasselbe Asset ersetzen einander, solange sie
// warten, auch wenn eins an den Lauf und eins an die Version geht; und solange ein beurteilendes Urteil nicht gescheitert
// ist, steht das Asset nicht mehr in „Neu“ (`judgedAssetIds`). Nach jedem Versuch lädt `HeldNotices` die Besetzung neu. Antwortet der Server auf „Passt“ mit 409
// `version_changed` (Rohmaterial-Set: der Agent hat dem Kandidaten inzwischen eine andere Version zugeordnet), ist nichts
// geschrieben (ebenso bei „Keiner passt“, wenn der Agent die Wahl verlegt hat); der Hinweis sagt das (`sets.held.errors.version_changed`), bietet kein „Erneut versuchen“ an
// (`isVersionChanged` in `lib/errors.ts`), und die neu geladene Liste zeigt die Version, um die es jetzt geht.
import type { SetDecisionInput } from "@kiste/api";
import { useRouter } from "@tanstack/react-router";
import { holdAction } from "@/components/sets/held";
import type { NoneInput } from "@/components/sets/none-dialog";
import type { CastEntry, CastRun } from "@/lib/cast";
import type { HeldAction, HeldInput, HeldTarget } from "@/lib/held-actions";

/** `projekt/slug` als Teile. */
function refParts(ref: string) {
  const [projectSlug = "", slug = ""] = ref.split("/");
  return { projectSlug, slug };
}

/** Der Lauf als Ziel einer Entscheidung. */
const runTarget = (run: Pick<CastRun, "id" | "ref" | "name">): HeldTarget => ({
  kind: "set",
  id: run.id,
  ...refParts(run.ref),
  name: run.name,
});

/** Die angezeigte (aktuelle) Version des Assets als Ziel eines Statuswechsels; ohne aktuelle Version keins. */
function versionTarget(entry: CastEntry): HeldTarget | undefined {
  if (entry.kind !== "asset" || entry.currentVersion === null) return undefined;
  return {
    kind: "asset",
    id: entry.assetId,
    projectSlug: refParts(entry.ref).projectSlug,
    slug: entry.slug,
    name: entry.name,
    version: entry.currentVersion,
  };
}

/** Der Lauf, über den ein Asset-Eintrag entscheidet: der der aktuellen Version (`currentRun`). */
const runOf = (entry: CastEntry) => (entry.kind === "asset" ? entry.currentRun : null);

/** Ein Urteil über das Asset des Eintrags, das seine aktuelle Version beurteilt. */
const judging = (entry: CastEntry) => ({ assetId: entry.assetId, judges: true });

/**
 * **Passt:** Hat der Lauf der aktuellen Version noch keine Entscheidung oder „Keiner passt“, bekommt er `picked` für die
 * angezeigte Wahl, mit der angezeigten Versionsnummer (nur so gibt die Entscheidung in einem Rohmaterial-Set frei; hat der
 * Agent inzwischen eine andere Version zugeordnet, antwortet der Server 409 `version_changed`). `picked` ersetzt `none`, so
 * bleibt für den Agenten kein „Keiner passt“ offen, das der Mensch zurückgenommen hat (ADR 0025, Nachtrag). Sonst wird die
 * angezeigte Version freigegeben, genau diese Nummer: Eine Version, die der Agent nach dem Laden hochlud, bleibt ungesehen,
 * wie sie ist.
 */
export function passInput(entry: CastEntry, from: string): HeldInput | undefined {
  const target = versionTarget(entry);
  if (target?.kind !== "asset") return undefined;
  const run = runOf(entry);
  // `run.pick` und `target.version` passen beim Laden immer zusammen: `currentRun` ist per Definition der Lauf, dessen
  // Wahl im Ziel die aktuelle Version IST (`runsOf` in `packages/core/src/db/cast.ts`). 409 `version_changed` gibt es also
  // nur, wenn der Agent nach dem Laden etwas geändert hat, und genau das sagt der Hinweis.
  if (run && run.decision !== "picked" && run.pick !== null) {
    const body: SetDecisionInput = {
      kind: "picked",
      number: run.pick,
      makeCurrent: false,
      version: target.version,
    };
    return {
      kind: "pass",
      target: runTarget(run),
      number: run.pick,
      body,
      from,
      verdictOn: judging(entry),
    };
  }
  return { kind: "approve", target, body: { status: "approved" }, from, verdictOn: judging(entry) };
}

/**
 * **Nehmen #n:** `picked` mit `makeCurrent`, ohne `version`: Der Mensch hat den Kandidaten gesehen, nicht die gebaute Version.
 * Am Asset aus dem Lauf der aktuellen Version, an einem wartenden Set ohne Ziel aus dessen Kandidaten. In einem
 * Rohmaterial-Set gibt das nicht frei, die Zeile bleibt unbeurteilt (`judges: false`); es ersetzt aber wie jedes Urteil
 * ein wartendes über dasselbe Asset. Ein Set ohne Ziel ist kein Asset der Besetzung: Dort ersetzt nur eine Entscheidung am
 * selben Set. Ohne Lauf `undefined`.
 */
export function takeInput(entry: CastEntry, number: number, from: string): HeldInput | undefined {
  const body: SetDecisionInput = { kind: "picked", number, makeCurrent: true };
  if (entry.kind === "candidate_set") {
    return {
      kind: "take",
      target: runTarget({ id: entry.assetId, ref: entry.ref, name: entry.name }),
      number,
      body,
      from,
    };
  }
  const run = entry.currentRun;
  if (!run) return undefined;
  return {
    kind: "take",
    target: runTarget(run),
    number,
    body,
    from,
    verdictOn: { assetId: entry.assetId, judges: !run.raw },
  };
}

/**
 * **Keiner passt** mit Lauf: die Entscheidung `none` mit Gründen und Notiz (verwirft die Version der Wahl), mit der
 * angezeigten Versionsnummer wie bei „Passt“: Hat der Agent die Wahl inzwischen verlegt, antwortet der Server 409
 * `version_changed`, und nichts wird verworfen, was der Mensch nicht gesehen hat (ADR 0025, Nachtrag).
 */
export function noneInput(entry: CastEntry, input: NoneInput, from: string): HeldInput | undefined {
  const run = runOf(entry);
  const target = versionTarget(entry);
  if (!run || target?.kind !== "asset") return undefined;
  const body: SetDecisionInput = { kind: "none", ...input, version: target.version };
  return { kind: "none", target: runTarget(run), body, from, verdictOn: judging(entry) };
}

/** **Keiner passt** ohne Lauf: die angezeigte Version wird verworfen, die Begründung darf fehlen. */
export function rejectInput(
  entry: CastEntry,
  reason: string | undefined,
  from: string,
): HeldInput | undefined {
  const target = versionTarget(entry);
  if (!target) return undefined;
  return {
    kind: "reject",
    target,
    body: reason === undefined ? { status: "rejected" } : { status: "rejected", reason },
    from,
    verdictOn: judging(entry),
  };
}

/**
 * Wo die Urteile eines Eintrags stehen: `row` an der Zeile („Neu“ und eine gemeldete Korrektur), `details` im
 * Aufgeklappten (jeder andere Zustand), `none` gar nicht. Ein Asset, das auf eine Wahl unter Kandidaten ohne Favorit wartet,
 * behält seinen Weg zur Frage (Set-Seite) und bekommt nur „Nehmen“ an den Kandidaten; ein Set ohne Ziel ebenso.
 * „Nehmen“ steht immer an den Kandidaten im Aufgeklappten.
 */
export function verdictPlace(entry: CastEntry): "row" | "details" | "none" {
  if (entry.kind !== "asset" || entry.currentVersion === null) return "none";
  if (entry.state === "new") return "row";
  if (entry.state === "waiting") {
    if (entry.reasons.includes("fix_reported")) return "row";
    if (entry.reasons.includes("candidates")) return "none";
  }
  return "details";
}

/** Die Assets, über die gerade ein beurteilendes Urteil unterwegs ist (zurückgehalten, gesendet oder eben angekommen). */
export const judgedAssetIds = (actions: readonly HeldAction[]): ReadonlySet<string> =>
  new Set(
    actions.flatMap((a) =>
      a.verdictOn?.judges && a.state !== "failed" ? [a.verdictOn.assetId] : [],
    ),
  );

/**
 * Das Urteil über ein Asset, das gerade wartet oder unterwegs ist (die Zeile zeigt es, solange man es noch ändern bzw.
 * zurücknehmen kann), das jüngste; sonst `undefined`. Wartend gibt es höchstens eins, weil Urteile über dasselbe Asset
 * einander ersetzen.
 */
export const pendingVerdict = (actions: readonly HeldAction[], assetId: string) =>
  actions.findLast(
    (a) => a.verdictOn?.assetId === assetId && (a.state === "held" || a.state === "sending"),
  );

/**
 * Die Urteile, gebunden an den Rückhalt-Speicher und die aktuelle Adresse („Rückgängig“ führt dorthin zurück). Jede Funktion
 * gibt die zurückgehaltene Aktion zurück, `undefined`, wenn der Eintrag das Urteil nicht kennt. `fromOf` nennt statt der
 * aktuellen Adresse eine eigene je Eintrag (der Durchgang: die Stelle dieses Assets, `?at=`).
 */
export function useVerdicts(fromOf?: (entry: CastEntry) => string) {
  const router = useRouter();
  const from = (entry: CastEntry) => fromOf?.(entry) ?? router.state.location.href;
  const hold = (input: HeldInput | undefined) => (input ? holdAction(input) : undefined);
  return {
    pass: (entry: CastEntry) => hold(passInput(entry, from(entry))),
    take: (entry: CastEntry, number: number) => hold(takeInput(entry, number, from(entry))),
    none: (entry: CastEntry, input: NoneInput) => hold(noneInput(entry, input, from(entry))),
    reject: (entry: CastEntry, reason: string | undefined) =>
      hold(rejectInput(entry, reason, from(entry))),
  };
}

export type Verdicts = ReturnType<typeof useVerdicts>;
