import { expect, test } from "vitest";
import { stretchPath } from "@/components/pass/verdict-mark";
import type { HeldAction } from "@/lib/held-actions";
import {
  enterChoice,
  markOf,
  nextOpen,
  type PassMark,
  parsePassSearch,
  passOrder,
  passSummary,
  progressTally,
  progressTone,
  reconcileMarks,
  startIndex,
  verdictMarkKind,
} from "@/lib/pass";
import { castEntry } from "./test-cast";

// Der Durchgang (ADR 0025, Abschnitt 4, #352): Reihenfolge, Stelle, nächstes Asset ohne Urteil, Urteile im Durchgang.

const RUN = {
  id: "set-boom",
  ref: "p/boom-lauf",
  name: "Boom, Lauf",
  candidates: 3,
  favorite: 1,
  pick: 1,
  decision: null,
  raw: false,
  note: "",
};
const BOOM = castEntry("p", "Boom", { state: "new", type: "audio", currentRun: RUN });
const ZISCH = castEntry("p", "Zisch", { state: "new", type: "audio" });
const HELD = castEntry("p", "Held", { state: "new", type: "image" });
const KNALL = castEntry("p", "Knall", { state: "new", type: "audio" });

test("Adresse: Typ und Stelle; Unbekanntes fällt weg", () => {
  expect(parsePassSearch({ type: "audio", at: "boom" })).toEqual({ type: "audio", at: "boom" });
  expect(parsePassSearch({ type: "klang", at: "" })).toEqual({ type: undefined, at: undefined });
  expect(parsePassSearch({ at: 2024 })).toEqual({ type: undefined, at: "2024" });
});

test("Reihenfolge wie in der Liste „Neu“: Gruppen nach Typ alphabetisch, darin die Reihenfolge des Servers", () => {
  const label = (type: string) => ({ audio: "Ton", image: "Bild" })[type] ?? type;
  expect(passOrder([BOOM, HELD, ZISCH], label).map((e) => e.name)).toEqual([
    "Held",
    "Boom",
    "Zisch",
  ]);
});

test("Stelle: der Slug aus ?at=, sonst (unbekannt, nicht mehr neu) das erste", () => {
  const list = [BOOM, ZISCH, KNALL];
  expect(startIndex(list, "zisch")).toBe(1);
  expect(startIndex(list, "weg")).toBe(0);
  expect(startIndex(list, undefined)).toBe(0);
});

const mark = (fields: Partial<PassMark> = {}): PassMark => ({
  verdict: "confirmed",
  state: "held",
  ...fields,
});

test("nächstes Asset ohne Urteil: danach, dann von vorn; ein gescheitertes Urteil zählt nicht; ohne offenes keins", () => {
  const list = [BOOM, ZISCH, KNALL];
  const marks = new Map([[ZISCH.assetId, mark()]]);
  expect(nextOpen(list, marks, 0)).toBe(2);
  expect(nextOpen(list, new Map([[KNALL.assetId, mark()]]), 1)).toBe(0);
  expect(nextOpen(list, new Map([[ZISCH.assetId, mark({ state: "failed" })]]), 0)).toBe(1);
  const all = new Map(list.map((e) => [e.assetId, mark({ state: "done" })]));
  expect(nextOpen(list, all, 2)).toBeUndefined();
});

const action = (fields: Partial<HeldAction>): HeldAction => ({
  id: 1,
  kind: "pass",
  target: { kind: "project", slug: "p", name: "P" },
  body: {},
  key: "k",
  from: "/",
  state: "held",
  ...fields,
});

test("Urteil aus der zurückgehaltenen Aktion: Passt und Freigeben bestätigen, Nehmen wählt um, Keiner passt und Verwerfen", () => {
  expect(markOf(action({ id: 4, kind: "pass", number: 1 }))).toEqual({
    verdict: "confirmed",
    actionId: 4,
    state: "held",
  });
  expect(markOf(action({ kind: "approve" })).verdict).toBe("confirmed");
  expect(markOf(action({ kind: "take", number: 2 }))).toMatchObject({
    verdict: "repicked",
    number: 2,
  });
  expect(markOf(action({ kind: "none" })).verdict).toBe("none");
  expect(markOf(action({ kind: "reject" })).verdict).toBe("none");
});

test("Abgleich mit dem Speicher: folgt dem Zustand; Rückgängig (wartend verschwunden) nimmt das Urteil zurück, ein angekommenes bleibt nach dem Hinweis", () => {
  const marks = new Map<string, PassMark>([
    [BOOM.assetId, mark({ actionId: 1 })],
    [ZISCH.assetId, mark({ actionId: 2, state: "sending" })],
    [KNALL.assetId, mark({ verdict: "commented", state: "done" })],
  ]);
  const same = reconcileMarks(marks, [action({ id: 1 }), action({ id: 2, state: "sending" })]);
  expect(same).toBe(marks);

  const undone = reconcileMarks(marks, [action({ id: 2, state: "done" })]);
  expect([...undone.keys()]).toEqual([ZISCH.assetId, KNALL.assetId]);
  expect(undone.get(ZISCH.assetId)?.state).toBe("done");

  // Der Hinweis des angekommenen ist weg: Das Urteil bleibt.
  expect(reconcileMarks(undone, []).get(ZISCH.assetId)?.state).toBe("done");
  // Ein gescheitertes, dessen Hinweis man schließt, ist kein Urteil mehr.
  const failed = reconcileMarks(marks, [action({ id: 1, state: "failed" })]);
  expect(failed.get(BOOM.assetId)?.state).toBe("failed");
  expect(reconcileMarks(failed, []).has(BOOM.assetId)).toBe(false);
});

test("Enter: ohne Wahl oder mit der Wahl des Laufs „Passt“, mit einem anderen Kandidaten „#n nehmen“, ohne Lauf immer „Passt“", () => {
  const all = () => true;
  expect(enterChoice(BOOM, undefined, all)).toEqual({ kind: "pass" });
  expect(enterChoice(BOOM, 1, all)).toEqual({ kind: "pass" });
  expect(enterChoice(BOOM, 2, all)).toEqual({ kind: "take", number: 2 });
  expect(enterChoice(BOOM, 2, () => false)).toEqual({ kind: "pass" });
  expect(enterChoice(ZISCH, 2, all)).toEqual({ kind: "pass" });
});

test("Zusammenfassung: bestätigt, umgewählt, keiner passt, kommentiert; an den Agenten geht alles außer bestätigt", () => {
  const list = [BOOM, ZISCH, KNALL, HELD];
  const marks = new Map<string, PassMark>([
    [BOOM.assetId, mark({ verdict: "repicked", number: 2, state: "done" })],
    [ZISCH.assetId, mark({ state: "done" })],
    [KNALL.assetId, mark({ verdict: "none", state: "sending" })],
    [HELD.assetId, mark({ verdict: "commented", state: "done" })],
  ]);
  const summary = passSummary(list, marks);
  expect(summary.counts).toEqual({ confirmed: 1, repicked: 1, none: 1, commented: 1 });
  expect(summary.toAgent.map(({ entry, mark }) => [entry.name, mark.verdict])).toEqual([
    ["Boom", "repicked"],
    ["Knall", "none"],
    ["Held", "commented"],
  ]);
});

test("Fortschritt: der Ton je Asset und der Zähler, nur Teile über 0, „offen“ immer", () => {
  const list = [BOOM, ZISCH, KNALL, HELD];
  expect(progressTally(list, new Map())).toEqual([{ tone: "open", count: 4 }]);
  const marks = new Map<string, PassMark>([
    [BOOM.assetId, mark({ verdict: "repicked", number: 2, state: "done" })],
    [ZISCH.assetId, mark({ state: "sending" })],
    [KNALL.assetId, mark({ verdict: "none", state: "failed" })],
  ]);
  expect(list.map((entry) => progressTone(marks.get(entry.assetId)))).toEqual([
    "repicked",
    "confirmed",
    "open",
    "open",
  ]);
  expect(progressTally(list, marks)).toEqual([
    { tone: "confirmed", count: 1 },
    { tone: "repicked", count: 1 },
    { tone: "open", count: 2 },
  ]);
  const all = new Map<string, PassMark>([
    ...marks,
    [KNALL.assetId, mark({ verdict: "none", state: "held" })],
    [HELD.assetId, mark({ verdict: "commented", state: "done" })],
  ]);
  expect(progressTally(list, all).map((part) => [part.tone, part.count])).toEqual([
    ["confirmed", 1],
    ["repicked", 1],
    ["none", 1],
    ["commented", 1],
    ["open", 0],
  ]);
});

test("Zeichen: Ring für Passt und Nehmen, Kreuz für Keiner passt, keins für Kommentar, Gescheitertes und Offenes", () => {
  expect(verdictMarkKind(mark({ state: "held" }))).toBe("ring");
  expect(verdictMarkKind(mark({ verdict: "repicked", number: 2, state: "done" }))).toBe("ring");
  expect(verdictMarkKind(mark({ verdict: "none", state: "sending" }))).toBe("cross");
  expect(verdictMarkKind(mark({ verdict: "commented", state: "done" }))).toBeUndefined();
  expect(verdictMarkKind(mark({ verdict: "none", state: "failed" }))).toBeUndefined();
  expect(verdictMarkKind(undefined)).toBeUndefined();
});

test("Zeichen: die Striche werden auf die Größe der Bühne gestreckt, x und y getrennt", () => {
  expect(stretchPath("M20 14 184 106", 400, 240)).toBe("M40 28 368 212");
  expect(stretchPath("M100 10c4 34 50-4 2 2", 200, 60)).toBe("M100 5c4 17 50-2 2 1");
});
