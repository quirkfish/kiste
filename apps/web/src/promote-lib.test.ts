import type { components } from "@kiste/api";
import { describe, expect, test } from "vitest";
import { canPromote, initialChoice, promoteBody, promoteTarget, suggestName } from "@/lib/promote";

describe("suggestName (#117)", () => {
  test.each([
    ["Anker, Lauf 1", "Anker"],
    ["Anker Lauf 2", "Anker"],
    ["Anker Run 3", "Anker"],
    ["Anker, Run 3", "Anker"],
    ["Anker - Lauf 12", "Anker"],
    ["Anker – Lauf 12", "Anker"],
    ["Anker: Lauf 4", "Anker"],
    ["Anker (Lauf 1)", "Anker"],
    ["Anker [Run 7]", "Anker"],
    ["Schiff, Lauf 2", "Schiff"],
    ["Raumschiff Mark 2, Lauf 3", "Raumschiff Mark 2"],
    ["anker lauf 1", "anker"],
    ["  Anker, Lauf 1  ", "Anker"],
  ])("%j wird zu %j", (name, expected) => {
    expect(suggestName(name)).toBe(expected);
  });

  test.each([
    // „Run“ ohne Nummer gehört zum Namen.
    ["Anchor Run", "Anchor Run"],
    // Nur am Ende: In der Mitte ist es Teil des Namens.
    ["Lauf 1 Anker", "Lauf 1 Anker"],
    ["Anker Lauf 1 final", "Anker Lauf 1 final"],
    // Keine Nummer, kein Lauf.
    ["Anker Lauf 1a", "Anker Lauf 1a"],
    ["Anker Laufwerk 3", "Anker Laufwerk 3"],
    // Bliebe nichts übrig, bleibt der Name, wie er ist.
    ["Lauf 2", "Lauf 2"],
    ["Run 12", "Run 12"],
    ["", ""],
  ])("%j bleibt %j", (name, expected) => {
    expect(suggestName(name)).toBe(expected);
  });

  test("der Vorschlag enthält keine Kandidatennummer: derselbe Name für einen und für viele Kandidaten", () => {
    expect(suggestName("Anker, Lauf 1")).not.toMatch(/\d/);
  });
});

describe("initialChoice", () => {
  test("beginnt mit einem neuen Asset und dem Vorschlag für den Namen", () => {
    expect(initialChoice("Anker, Lauf 1")).toEqual({ mode: "new-asset", name: "Anker" });
  });
});

describe("canPromote", () => {
  test("ein neues Asset braucht einen Namen", () => {
    expect(canPromote({ mode: "new-asset", name: "Anker" })).toBe(true);
    expect(canPromote({ mode: "new-asset", name: "   " })).toBe(false);
  });

  test("eine neue Version braucht ein Ziel; der Name zählt dann nicht", () => {
    expect(canPromote({ mode: "new-version", name: "" })).toBe(false);
    expect(canPromote({ mode: "new-version", name: "", target: { id: "a1", name: "Hull" } })).toBe(
      true,
    );
  });
});

describe("promoteBody", () => {
  test("neues Asset: die IDs der Kandidaten in ihrer Reihenfolge und der getrimmte Name", () => {
    const body: components["schemas"]["CandidatesPromote"] = promoteBody(
      { mode: "new-asset", name: "  Anker  " },
      ["c3", "c1"],
    );
    expect(body).toEqual({ ids: ["c3", "c1"], target: { kind: "new-asset", name: "Anker" } });
  });

  test("neue Version: das Asset, das als Ziel gewählt ist", () => {
    expect(
      promoteBody({ mode: "new-version", name: "egal", target: { id: "a1", name: "Hull" } }, [
        "c2",
      ]),
    ).toEqual({ ids: ["c2"], target: { kind: "new-version", assetId: "a1" } });
  });
});

describe("promoteTarget", () => {
  test("neues Asset: die Ref folgt dem Namen, die Version ist die erste", () => {
    expect(promoteTarget({ mode: "new-asset", name: "Anker Gold" }, "space-boys")).toEqual({
      ref: "space-boys/anker-gold",
      version: 1,
    });
    expect(promoteTarget({ mode: "new-asset", name: "  " }, "space-boys")).toBeUndefined();
  });

  test("neue Version: die Ref des Ziels und die Nummer nach seiner aktuellen", () => {
    const target = { id: "a1", name: "Hull", ref: "space-boys/hull", currentVersion: 3 };
    expect(promoteTarget({ mode: "new-version", name: "", target }, "space-boys")).toEqual({
      ref: "space-boys/hull",
      version: 4,
    });
    expect(promoteTarget({ mode: "new-version", name: "" }, "space-boys")).toBeUndefined();
    // Ohne Ref und Version (ein Ziel, das nur Name und ID kennt) bleibt der Name, und es wird die erste.
    expect(
      promoteTarget(
        { mode: "new-version", name: "", target: { id: "a1", name: "Hull" } },
        "space-boys",
      ),
    ).toEqual({ ref: "Hull", version: 1 });
  });
});
