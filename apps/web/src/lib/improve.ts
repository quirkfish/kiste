// „Übernehmen & verbessern“ (ADR 0014): erst übernehmen, dann die Punkte als Kommentare mit Anker an die neue Version.
// Scheitert die Übernahme, passiert nichts weiter. Scheitert ein Kommentar, bleibt die Übernahme bestehen, und ein neuer
// Anlauf (`runImprove` mit dem Stand davor) wiederholt nur, was fehlt. Kommentare haben keinen `Idempotency-Key`: Ging ein
// Aufruf unklar aus (das Netz riss ab, der Server antwortete 5xx), sieht der neue Anlauf erst nach, ob der Thread schon da
// ist, statt ihn ein zweites Mal anzulegen. Ohne React; die Aufrufe der API kommen als `ImproveDeps`.
import { type Comment, KisteApiError, type PromoteResult } from "@kiste/api";
import { isNetworkError } from "@/lib/errors";
import type { Anchor } from "@/lib/pins";

/** Ein Punkt, der als Kommentar an die neue Version geht: seine Stelle und der Text. */
export type Point = { anchor: Anchor; text: string };

/** Wo ein Punkt auf dem Weg ist. `unclear`: Der Aufruf ging unklar aus, vielleicht gibt es den Thread schon. */
export type PointState =
  | { status: "pending" }
  | { status: "done"; commentId: string }
  | { status: "failed"; error: Error; unclear: boolean };

export type ImproveState = {
  /** Ergebnis der Übernahme; fehlt, solange sie nicht gelungen ist. */
  promoted?: PromoteResult;
  /** Warum die Übernahme scheiterte (dann ist sonst nichts geschehen). */
  promoteError?: Error;
  /** Je Punkt der Stand, in der Reihenfolge der Punkte. */
  points: PointState[];
};

/** Die Aufrufe, die `runImprove` braucht; der Aufrufer bindet Schlüssel und Cache. */
export type ImproveDeps = {
  promote: () => Promise<PromoteResult>;
  createComment: (
    assetId: string,
    input: { body: string; version: number; anchor: Anchor },
  ) => Promise<Comment>;
  listComments: (assetId: string) => Promise<readonly Comment[]>;
};

const toError = (error: unknown) => (error instanceof Error ? error : new Error(String(error)));

/**
 * Weiß man nach diesem Fehler nicht, ob der Server etwas angelegt hat? So ist es ohne Antwort (das Netz riss ab) und bei
 * einem Fehler des Servers (5xx, auch eines Proxys); eine Ablehnung (4xx) ist eindeutig: Es entstand nichts.
 */
export const isUnclear = (error: Error) =>
  isNetworkError(error) || (error instanceof KisteApiError && error.status >= 500);

/** Ein Wert als Text mit sortierten Schlüsseln: gleich, wenn der Inhalt gleich ist, gleich in welcher Reihenfolge er steht. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (typeof value === "object" && value !== null) {
    const entries = Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

/**
 * Der Thread zu diesem Punkt an der neuen Version, falls es ihn schon gibt: Wurzelkommentar mit gleichem Anker und Text.
 * Was ein früherer Punkt schon für sich beansprucht hat, zählt nicht (zwei gleiche Punkte sind zwei Threads).
 */
function existingThread(
  comments: readonly Comment[],
  point: Point,
  version: number,
  states: readonly PointState[],
): Comment | undefined {
  const claimed = new Set(states.flatMap((s) => (s.status === "done" ? [s.commentId] : [])));
  return comments.find(
    (c) =>
      c.parentId === null &&
      c.version === version &&
      !claimed.has(c.id) &&
      c.body.trim() === point.text.trim() &&
      c.anchor !== null &&
      canonical(c.anchor) === canonical(point.anchor),
  );
}

/**
 * Führt „Übernehmen & verbessern“ aus oder setzt es fort: `previous` ist der Stand eines früheren Anlaufs mit denselben
 * Punkten. Die Übernahme läuft nur, solange sie nicht gelungen ist; die Punkte folgen in ihrer Reihenfolge, und beim
 * ersten, der scheitert, ist Schluss (die Threads sollen in der Reihenfolge der Punkte entstehen, auch nach einem neuen
 * Anlauf). `onProgress` bekommt jeden neuen Stand; der letzte ist auch das Ergebnis.
 */
export async function runImprove(
  deps: ImproveDeps,
  points: readonly Point[],
  previous: ImproveState | undefined,
  onProgress: (state: ImproveState) => void,
): Promise<ImproveState> {
  let state: ImproveState = {
    ...previous,
    points:
      previous?.points.length === points.length
        ? previous.points
        : points.map((): PointState => ({ status: "pending" })),
  };
  const report = (next: ImproveState) => {
    state = next;
    onProgress(state);
    return state;
  };
  const setPoint = (index: number, point: PointState) =>
    report({ ...state, points: state.points.map((old, i) => (i === index ? point : old)) });

  let promoted = state.promoted;
  if (!promoted) {
    try {
      promoted = await deps.promote();
    } catch (error) {
      return report({ ...state, promoteError: toError(error) });
    }
    report({ ...state, promoted, promoteError: undefined });
  }
  const version = promoted.versions.at(-1)?.number;
  if (version === undefined) return state;

  for (const [index, point] of points.entries()) {
    const current = state.points[index];
    if (!current || current.status === "done") continue;
    // Nach einem unklaren Fehler erst nachsehen: Vielleicht legte der Server den Kommentar an, nur die Antwort ging verloren.
    if (current.status === "failed" && current.unclear) {
      try {
        const found = existingThread(
          await deps.listComments(promoted.asset.id),
          point,
          version,
          state.points,
        );
        if (found) {
          setPoint(index, { status: "done", commentId: found.id });
          continue;
        }
      } catch (error) {
        return setPoint(index, { status: "failed", error: toError(error), unclear: true });
      }
    }
    try {
      const created = await deps.createComment(promoted.asset.id, {
        body: point.text,
        version,
        anchor: point.anchor,
      });
      setPoint(index, { status: "done", commentId: created.id });
    } catch (error) {
      const failure = toError(error);
      return setPoint(index, { status: "failed", error: failure, unclear: isUnclear(failure) });
    }
  }
  return state;
}
