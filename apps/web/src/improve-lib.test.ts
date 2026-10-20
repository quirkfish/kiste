import { type Comment, KisteApiError, KisteNetworkError, type PromoteResult } from "@kiste/api";
import { describe, expect, test } from "vitest";
import { type ImproveDeps, isUnclear, type Point, runImprove } from "@/lib/improve";
import { comment } from "./test-comments";
import { version } from "./test-utils";

const HECK: Point = { anchor: { kind: "point", x: 0.2, y: 0.5 }, text: "Heck breiter" };
const KABINE: Point = { anchor: { kind: "point", x: 0.5, y: 0.3 }, text: "Kabine kleiner" };
const BUG: Point = { anchor: { kind: "point", x: 0.9, y: 0.9 }, text: "Bug links" };

const RESULT = {
  asset: { id: "a-ship", ref: "space/schiff", name: "Schiff" },
  versions: [version("a-ship", 3)],
} as unknown as PromoteResult;

const down = () => new KisteNetworkError(new TypeError("Failed to fetch"));
const refused = () => new KisteApiError(422, { error: { code: "anchor_invalid" } });

/**
 * Ein Server in Reihenfolge der Aufrufe: `log` hält jeden Aufruf fest. `fail` bestimmt je Aufruf, ob er scheitert; mit
 * `stored` legt der Server den Kommentar trotz Fehler an (die Antwort ging verloren).
 */
function fakes(
  options: {
    promote?: (call: number) => Error | undefined;
    comment?: (point: string, call: number) => Error | undefined;
    stored?: boolean;
  } = {},
) {
  const log: string[] = [];
  const comments: Comment[] = [];
  let promotes = 0;
  const tries = new Map<string, number>();
  const deps: ImproveDeps = {
    promote: async () => {
      log.push("promote");
      const error = options.promote?.(++promotes);
      if (error) throw error;
      return RESULT;
    },
    createComment: async (assetId, input) => {
      log.push(`comment ${assetId} v${input.version} ${input.body}`);
      const call = (tries.get(input.body) ?? 0) + 1;
      tries.set(input.body, call);
      const error = options.comment?.(input.body, call);
      if (error && !options.stored) throw error;
      const created = comment(assetId, `c${comments.length + 1}`, {
        version: input.version,
        body: input.body,
        anchor: input.anchor,
      });
      comments.push(created);
      if (error) throw error;
      return created;
    },
    listComments: async (assetId) => {
      log.push(`list ${assetId}`);
      return comments;
    },
  };
  return { deps, log, comments };
}

describe("runImprove", () => {
  test("erst die Übernahme, dann die Punkte in ihrer Reihenfolge, jeder an der neuen Version", async () => {
    const { deps, log } = fakes();
    const state = await runImprove(deps, [HECK, KABINE], undefined, () => {});
    expect(log).toEqual([
      "promote",
      "comment a-ship v3 Heck breiter",
      "comment a-ship v3 Kabine kleiner",
    ]);
    expect(state.promoted).toBe(RESULT);
    expect(state.points.map((point) => point.status)).toEqual(["done", "done"]);
  });

  test("scheitert die Übernahme, passiert nichts weiter: kein Kommentar, die Punkte warten", async () => {
    const { deps, log } = fakes({ promote: () => down() });
    const state = await runImprove(deps, [HECK, KABINE], undefined, () => {});
    expect(log).toEqual(["promote"]);
    expect(state.promoted).toBeUndefined();
    expect(state.promoteError).toBeInstanceOf(KisteNetworkError);
    expect(state.points.map((point) => point.status)).toEqual(["pending", "pending"]);
  });

  test("scheitert ein Kommentar, bleibt die Übernahme; die Punkte dahinter werden nicht versucht (die Reihenfolge der Threads bleibt)", async () => {
    const { deps, log } = fakes({
      comment: (body) => (body === "Kabine kleiner" ? refused() : undefined),
    });
    const state = await runImprove(deps, [HECK, KABINE, BUG], undefined, () => {});
    expect(log).toEqual([
      "promote",
      "comment a-ship v3 Heck breiter",
      "comment a-ship v3 Kabine kleiner",
    ]);
    expect(state.promoted).toBe(RESULT);
    expect(state.points.map((point) => point.status)).toEqual(["done", "failed", "pending"]);
    expect(state.points[1]).toMatchObject({ status: "failed", unclear: false });
  });

  test("Erneut versuchen wiederholt nur, was fehlt: keine zweite Übernahme, kein Punkt doppelt", async () => {
    const { deps, log } = fakes({
      comment: (body, call) => (body === "Kabine kleiner" && call === 1 ? refused() : undefined),
    });
    const first = await runImprove(deps, [HECK, KABINE, BUG], undefined, () => {});
    log.length = 0;
    const second = await runImprove(deps, [HECK, KABINE, BUG], first, () => {});
    expect(log).toEqual(["comment a-ship v3 Kabine kleiner", "comment a-ship v3 Bug links"]);
    expect(second.points.map((point) => point.status)).toEqual(["done", "done", "done"]);
  });

  test("nach einem unklaren Fehler (Netz abgebrochen) sieht das Wiederholen erst nach, ob der Thread schon da ist", async () => {
    const { deps, log, comments } = fakes({
      comment: (body, call) => (body === "Kabine kleiner" && call === 1 ? down() : undefined),
      stored: true, // der Server hat den Kommentar angelegt, nur die Antwort ging verloren
    });
    const first = await runImprove(deps, [HECK, KABINE, BUG], undefined, () => {});
    expect(first.points[1]).toMatchObject({ status: "failed", unclear: true });
    log.length = 0;
    const second = await runImprove(deps, [HECK, KABINE, BUG], first, () => {});
    expect(log).toEqual(["list a-ship", "comment a-ship v3 Bug links"]);
    expect(comments.map((c) => c.body)).toEqual(["Heck breiter", "Kabine kleiner", "Bug links"]);
    expect(second.points.map((point) => point.status)).toEqual(["done", "done", "done"]);
    expect(second.points[1]).toMatchObject({ status: "done", commentId: "c2" });
  });

  test("ist der Thread nach dem unklaren Fehler nicht da, wird er angelegt", async () => {
    const { deps, log, comments } = fakes({
      comment: (body, call) => (body === "Heck breiter" && call === 1 ? down() : undefined),
    });
    const first = await runImprove(deps, [HECK], undefined, () => {});
    log.length = 0;
    const second = await runImprove(deps, [HECK], first, () => {});
    expect(log).toEqual(["list a-ship", "comment a-ship v3 Heck breiter"]);
    expect(comments).toHaveLength(1);
    expect(second.points[0]?.status).toBe("done");
  });

  test("nach einer eindeutigen Ablehnung wird nicht erst nachgesehen: Es entstand nichts", async () => {
    const { deps, log } = fakes({
      comment: (_body, call) => (call === 1 ? refused() : undefined),
    });
    const first = await runImprove(deps, [HECK], undefined, () => {});
    log.length = 0;
    await runImprove(deps, [HECK], first, () => {});
    expect(log).toEqual(["comment a-ship v3 Heck breiter"]);
  });

  test("zwei gleiche Punkte: Der Fund gehört dem, der noch keinen Kommentar hat", async () => {
    const { deps, log, comments } = fakes({
      comment: (_body, call) => (call === 2 ? down() : undefined),
      stored: true,
    });
    const first = await runImprove(deps, [HECK, { ...HECK }], undefined, () => {});
    expect(comments).toHaveLength(2);
    expect(first.points.map((point) => point.status)).toEqual(["done", "failed"]);
    log.length = 0;
    const second = await runImprove(deps, [HECK, { ...HECK }], first, () => {});
    // Der zweite findet seinen eigenen Kommentar (c2), nicht den des ersten (c1); nichts wird noch einmal angelegt.
    expect(log).toEqual(["list a-ship"]);
    expect(second.points[1]).toMatchObject({ status: "done", commentId: "c2" });
    expect(comments).toHaveLength(2);
  });

  test("Antworten und Kommentare anderer Versionen zählen beim Nachsehen nicht", async () => {
    const { deps, log, comments } = fakes({
      comment: (_body, call) => (call === 1 ? down() : undefined),
    });
    const first = await runImprove(deps, [HECK], undefined, () => {});
    comments.push(
      comment("a-ship", "x1", { version: 2, body: HECK.text, anchor: HECK.anchor }),
      comment("a-ship", "x2", { version: 3, body: HECK.text, anchor: HECK.anchor, parentId: "c0" }),
      comment("a-ship", "x3", {
        version: 3,
        body: HECK.text,
        anchor: { kind: "point", x: 0.2, y: 0.6 },
      }),
    );
    log.length = 0;
    await runImprove(deps, [HECK], first, () => {});
    expect(log).toEqual(["list a-ship", "comment a-ship v3 Heck breiter"]);
  });

  test("scheitert schon das Nachsehen, bleibt der Punkt unklar und nichts wird angelegt", async () => {
    const { deps, log } = fakes({
      comment: (_body, call) => (call === 1 ? down() : undefined),
    });
    const first = await runImprove(deps, [HECK], undefined, () => {});
    deps.listComments = async () => {
      log.push("list failed");
      throw down();
    };
    log.length = 0;
    const second = await runImprove(deps, [HECK], first, () => {});
    expect(log).toEqual(["list failed"]);
    expect(second.points[0]).toMatchObject({ status: "failed", unclear: true });
  });

  test("meldet den Stand nach der Übernahme und nach jedem Punkt", async () => {
    const { deps } = fakes();
    const seen: string[] = [];
    await runImprove(deps, [HECK, KABINE], undefined, (state) =>
      seen.push(
        `${state.promoted ? "promoted" : "-"} ${state.points.map((p) => p.status).join(",")}`,
      ),
    );
    expect(seen).toEqual([
      "promoted pending,pending",
      "promoted done,pending",
      "promoted done,done",
    ]);
  });

  test("ohne Punkte ist es eine Übernahme", async () => {
    const { deps, log } = fakes();
    const state = await runImprove(deps, [], undefined, () => {});
    expect(log).toEqual(["promote"]);
    expect(state.points).toEqual([]);
  });
});

describe("isUnclear", () => {
  test("ohne Antwort oder mit einem Fehler des Servers (5xx) weiß man nicht, ob etwas entstand", () => {
    expect(isUnclear(down())).toBe(true);
    expect(isUnclear(new TypeError("Failed to fetch"))).toBe(true);
    expect(isUnclear(new KisteApiError(500, {}))).toBe(true);
    expect(isUnclear(new KisteApiError(502, {}))).toBe(true);
  });

  test("eine Ablehnung (4xx) ist eindeutig: Es entstand nichts", () => {
    expect(isUnclear(new KisteApiError(422, {}))).toBe(false);
    expect(isUnclear(new KisteApiError(403, {}))).toBe(false);
    expect(isUnclear(new KisteApiError(404, {}))).toBe(false);
    expect(isUnclear(new Error("anderes"))).toBe(false);
  });
});
