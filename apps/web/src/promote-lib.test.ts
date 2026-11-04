import type { components } from "@kiste/api";
import { describe, expect, test } from "vitest";
import { canPromote, initialChoice, promoteBody, promoteTarget } from "@/lib/promote";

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
