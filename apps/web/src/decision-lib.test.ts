import { describe, expect, test } from "vitest";
import { blocker, DECISIONS, isConfirmKey, newDraft, outcomeInput } from "@/lib/decision";
import { candidate } from "./test-candidates";

const free = candidate("s", 11);
const taken = candidate("s", 3, {
  promoted: {
    versionId: "v",
    assetId: "a",
    ref: "space/anker",
    version: 1,
    by: null,
    at: "2026-10-19T12:00:00.000Z",
  },
});
const choice = { mode: "new-asset", name: "Anker" } as const;
const noName = { mode: "new-asset", name: " " } as const;
const noTarget = { mode: "new-version", name: "" } as const;

describe("blocker: was „Entscheiden“ noch hindert", () => {
  test("es gibt vier Entscheidungen, in dieser Reihenfolge", () => {
    expect(DECISIONS).toEqual(["promote", "improve", "refine", "none"]);
  });

  test("Übernehmen braucht den Besten", () => {
    expect(blocker("promote", { choice, points: 0 })).toBe("best");
    expect(blocker("promote", { best: free, choice, points: 0 })).toBeUndefined();
  });

  test("ein schon übernommener Kandidat lässt sich nicht noch einmal übernehmen", () => {
    expect(blocker("promote", { best: taken, choice, points: 0 })).toBe("promoted");
    expect(blocker("improve", { best: taken, choice, points: 2 })).toBe("promoted");
  });

  test("ein neues Asset braucht einen Namen, eine neue Version ein Ziel", () => {
    expect(blocker("promote", { best: free, choice: noName, points: 0 })).toBe("target");
    expect(blocker("promote", { best: free, choice: noTarget, points: 0 })).toBe("target");
    expect(
      blocker("promote", {
        best: free,
        choice: { mode: "new-version", name: "", target: { id: "a", name: "Hull" } },
        points: 0,
      }),
    ).toBeUndefined();
  });

  test("Übernehmen & verbessern braucht mindestens einen Punkt; ohne wäre es Übernehmen", () => {
    expect(blocker("improve", { best: free, choice, points: 0 })).toBe("points");
    expect(blocker("improve", { best: free, choice, points: 1 })).toBeUndefined();
  });

  test("der Beste kommt vor dem Ziel und dem Punkt: Es nennt immer das Erste, was fehlt", () => {
    expect(blocker("improve", { choice: noName, points: 0 })).toBe("best");
    expect(blocker("improve", { best: free, choice: noName, points: 0 })).toBe("target");
  });

  test("Neuer Lauf und Keiner passt brauchen weder Besten noch Ziel noch Punkte", () => {
    for (const kind of ["refine", "none"] as const) {
      expect(blocker(kind, { choice: noName, points: 0 })).toBeUndefined();
    }
  });
});

describe("outcomeInput", () => {
  test("Neuer Lauf: Art, Gründe in der Reihenfolge der festen Liste (jeder einmal) und die Notiz ohne Ränder", () => {
    expect(
      outcomeInput(
        "refine",
        { reasons: ["style", "proportions", "style"], note: "  Mehr wie #3.  ", rejectAll: false },
        12,
      ),
    ).toEqual({
      outcome: "refine",
      reasons: ["proportions", "style"],
      note: "Mehr wie #3.",
      rejectAll: false,
    });
  });

  test("Neuer Lauf verwirft nie etwas, auch wenn das Kästchen noch gesetzt wäre", () => {
    expect(outcomeInput("refine", { reasons: [], note: "", rejectAll: true }, 12).rejectAll).toBe(
      false,
    );
  });

  test("Keiner passt verwirft die offenen Kandidaten, wenn es angekreuzt ist und es welche gibt", () => {
    expect(outcomeInput("none", newDraft("none"), 24)).toEqual({
      outcome: "none",
      reasons: [],
      note: "",
      rejectAll: true,
    });
    expect(outcomeInput("none", { ...newDraft("none"), rejectAll: false }, 24).rejectAll).toBe(
      false,
    );
    expect(outcomeInput("none", newDraft("none"), 0).rejectAll).toBe(false);
  });
});

describe("newDraft", () => {
  test("„Keiner passt“ beginnt mit dem Kreuz bei „Alle offenen verwerfen“ (Entscheidung Rainer), „Neuer Lauf“ ohne", () => {
    expect(newDraft("none")).toEqual({ reasons: [], note: "", rejectAll: true });
    expect(newDraft("refine")).toEqual({ reasons: [], note: "", rejectAll: false });
  });
});

describe("isConfirmKey", () => {
  const key = (init: Partial<KeyboardEvent>) => ({
    key: "Enter",
    metaKey: false,
    ctrlKey: false,
    ...init,
  });

  test("⌘↵ am Mac und Strg+↵ sonst bestätigen, Enter allein nicht", () => {
    expect(isConfirmKey(key({ metaKey: true }))).toBe(true);
    expect(isConfirmKey(key({ ctrlKey: true }))).toBe(true);
    expect(isConfirmKey(key({}))).toBe(false);
    expect(isConfirmKey(key({ key: "a", metaKey: true }))).toBe(false);
  });
});
