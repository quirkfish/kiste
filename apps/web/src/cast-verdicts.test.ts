// Die Urteile an einer Zeile der Besetzung (ADR 0025, Abschnitt 3, #351): welche Anfrage ein Urteil für einen Eintrag schickt,
// wo die Knöpfe stehen und welche Zeilen solange nicht mehr „Neu“ sind.
import { expect, test } from "vitest";
import {
  judgedAssetIds,
  noneInput,
  passInput,
  rejectInput,
  takeInput,
  verdictPlace,
} from "@/components/cast/verdicts";
import type { HeldAction } from "@/lib/held-actions";
import { castEntry } from "./test-cast";

const FROM = "/p/space-boys?state=new";
const RUN = {
  id: "set-lauf",
  ref: "space-boys/boom-lauf",
  name: "Boom, Lauf 1",
  candidates: 3,
  favorite: 1,
  pick: 1,
  decision: null,
  raw: false,
  note: "",
};
const BOOM = castEntry("space-boys", "Boom", { state: "new", currentVersion: 3, currentRun: RUN });
const SKIZZE = castEntry("space-boys", "Skizze", { state: "new", currentVersion: 2 });

test("Passt mit unentschiedenem Lauf: Entscheidung picked für die angezeigte Wahl mit der angezeigten Version", () => {
  expect(passInput(BOOM, FROM)).toEqual({
    kind: "pass",
    target: {
      kind: "set",
      id: "set-lauf",
      projectSlug: "space-boys",
      slug: "boom-lauf",
      name: "Boom, Lauf 1",
    },
    number: 1,
    body: { kind: "picked", number: 1, makeCurrent: false, version: 3 },
    from: FROM,
    verdictOn: { assetId: BOOM.assetId, judges: true },
  });
});

test("Passt mit Lauf: Nummer und Version stammen aus demselben Eintrag, `currentRun` ist der Lauf, dessen Wahl die aktuelle Version ist", () => {
  // Anderer Favorit, andere Wahl, andere Version: die Anfrage nennt genau Wahl und aktuelle Version des Eintrags.
  const other = castEntry("space-boys", "Zisch", {
    state: "new",
    currentVersion: 7,
    currentRun: { ...RUN, favorite: 2, pick: 3 },
  });
  expect(passInput(other, FROM)?.body).toEqual({
    kind: "picked",
    number: 3,
    makeCurrent: false,
    version: 7,
  });
  // Ohne Wahl (kommt für den Lauf der aktuellen Version nicht vor) bleibt nur das Freigeben der Version.
  const noPick = { ...other, currentRun: { ...RUN, pick: null } };
  expect(passInput(noPick, FROM)).toMatchObject({ kind: "approve", body: { status: "approved" } });
});

test("Passt nach Keiner passt: Der Lauf bekommt picked für seine Wahl mit der angezeigten Version (ersetzt none)", () => {
  const refused = { ...BOOM, currentRun: { ...RUN, decision: "none" as const } };
  expect(passInput(refused, FROM)).toMatchObject({
    kind: "pass",
    target: { kind: "set", id: "set-lauf" },
    number: 1,
    body: { kind: "picked", number: 1, makeCurrent: false, version: 3 },
    verdictOn: { assetId: BOOM.assetId, judges: true },
  });
});

test("Passt ohne Lauf oder mit entschiedenem Lauf: die angezeigte Version wird freigegeben", () => {
  const approve = {
    kind: "approve",
    target: {
      kind: "asset",
      id: SKIZZE.assetId,
      projectSlug: "space-boys",
      slug: "skizze",
      name: "Skizze",
      version: 2,
    },
    body: { status: "approved" },
    from: FROM,
    verdictOn: { assetId: SKIZZE.assetId, judges: true },
  };
  expect(passInput(SKIZZE, FROM)).toEqual(approve);
  const decided = { ...SKIZZE, currentRun: { ...RUN, decision: "picked" as const } };
  expect(passInput(decided, FROM)).toEqual(approve);
  // Ohne aktuelle Version gibt es nichts zu bestätigen.
  expect(passInput({ ...SKIZZE, currentVersion: null }, FROM)).toBeUndefined();
});

test("Nehmen #n: picked mit makeCurrent ohne version; im Rohmaterial-Set bleibt die Zeile unbeurteilt", () => {
  expect(takeInput(BOOM, 2, FROM)).toEqual({
    kind: "take",
    target: {
      kind: "set",
      id: "set-lauf",
      projectSlug: "space-boys",
      slug: "boom-lauf",
      name: "Boom, Lauf 1",
    },
    number: 2,
    body: { kind: "picked", number: 2, makeCurrent: true },
    from: FROM,
    verdictOn: { assetId: BOOM.assetId, judges: true },
  });
  const raw = { ...BOOM, currentRun: { ...RUN, raw: true } };
  expect(takeInput(raw, 2, FROM)?.verdictOn).toEqual({ assetId: BOOM.assetId, judges: false });
  // Ein wartendes Set ohne Ziel nimmt aus seinen eigenen Kandidaten.
  const set = castEntry("space-boys", "Stile", {
    kind: "candidate_set",
    state: "waiting",
    currentVersion: null,
    status: null,
  });
  expect(takeInput(set, 3, FROM)).toMatchObject({
    target: { kind: "set", id: set.assetId, slug: "stile", name: "Stile" },
    body: { kind: "picked", number: 3, makeCurrent: true },
  });
  // Ein Set ohne Ziel ist kein Asset der Besetzung: Dort ersetzt nur eine Entscheidung am selben Set.
  expect(takeInput(set, 3, FROM)?.verdictOn).toBeUndefined();
  expect(takeInput(SKIZZE, 1, FROM)).toBeUndefined();
});

test("Keiner passt: mit Lauf die Entscheidung none, ohne Lauf Verwerfen der angezeigten Version", () => {
  expect(noneInput(BOOM, { reasons: ["style"], note: "zu bunt" }, FROM)).toMatchObject({
    kind: "none",
    target: { kind: "set", id: "set-lauf" },
    // Die angezeigte Version: Hat der Agent die Wahl inzwischen verlegt, antwortet der Server 409 `version_changed`.
    body: { kind: "none", reasons: ["style"], note: "zu bunt", version: 3 },
    verdictOn: { assetId: BOOM.assetId, judges: true },
  });
  expect(rejectInput(SKIZZE, "unscharf", FROM)).toMatchObject({
    kind: "reject",
    target: { kind: "asset", id: SKIZZE.assetId, version: 2 },
    body: { status: "rejected", reason: "unscharf" },
    verdictOn: { assetId: SKIZZE.assetId, judges: true },
  });
  expect(rejectInput(SKIZZE, undefined, FROM)?.body).toEqual({ status: "rejected" });
});

test("verdictPlace: Neu und gemeldete Korrektur an der Zeile, Kandidaten ohne Favorit nur Nehmen, sonst im Aufgeklappten", () => {
  expect(verdictPlace(BOOM)).toBe("row");
  expect(verdictPlace({ ...BOOM, state: "waiting", reasons: ["fix_reported"] })).toBe("row");
  expect(verdictPlace({ ...BOOM, state: "waiting", reasons: ["candidates"] })).toBe("none");
  expect(verdictPlace({ ...BOOM, state: "waiting", reasons: ["mentioned"] })).toBe("details");
  expect(verdictPlace({ ...BOOM, state: "in_game" })).toBe("details");
  expect(verdictPlace({ ...BOOM, currentVersion: null })).toBe("none");
  expect(verdictPlace({ ...BOOM, kind: "candidate_set" })).toBe("none");
});

test("judgedAssetIds: wartende, laufende und angekommene Urteile; gescheiterte nicht", () => {
  const action = (
    assetId: string | undefined,
    state: HeldAction["state"],
    judges = true,
  ): HeldAction => ({
    id: 1,
    kind: "approve",
    target: {
      kind: "asset",
      id: "x",
      projectSlug: "p",
      slug: "x",
      name: "X",
      version: 1,
    },
    body: {},
    key: "k",
    from: FROM,
    state,
    verdictOn: assetId === undefined ? undefined : { assetId, judges },
  });
  expect([
    ...judgedAssetIds([
      action("a", "held"),
      action("b", "sending"),
      action("c", "done"),
      action("d", "failed"),
      action(undefined, "held"),
      action("e", "held", false),
    ]),
  ]).toEqual(["a", "b", "c"]);
});
