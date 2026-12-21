// The store of held actions (ADR 0020) with a fake clock: 5 s hold, undo without traces, immediate sending
// when leaving the page, the same `Idempotency-Key` on the second attempt, and the notices afterwards.
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
  createHeldStore,
  DONE_MS,
  decidingSetIds,
  type HeldAction,
  type HeldInput,
  HOLD_MS,
  keepingNumbers,
  MAX_FAILED_NOTICES,
  noticesOf,
  seenProjectSlugs,
  targetName,
} from "@/lib/held-actions";

const SET = { id: "set1", projectSlug: "moonbase", slug: "anchor-run", name: "Anchor run" };
const take = (number: number, set = SET): HeldInput => ({
  kind: "take",
  target: { kind: "set", ...set },
  number,
  body: { kind: "picked", number },
  from: "/?entry=moonbase/anchor-run",
});
const keep = (number: number): HeldInput => ({
  kind: "keep",
  target: { kind: "set", ...SET },
  number,
  body: { ids: [`set1-v${number}`], target: { kind: "new-asset", name: `anchor_${number}` } },
  from: "/p/moonbase/sets/anchor-run",
});

/** A store whose `send` records the calls and fails with `fail`. */
function store(fail: (action: HeldAction, nth: number) => Error | undefined = () => undefined) {
  const sent: { id: number; key: string; body: unknown }[] = [];
  const settled: HeldAction["state"][] = [];
  let keys = 0;
  const held = createHeldStore({
    makeKey: () => `key-${++keys}`,
    send: async (action) => {
      sent.push({ id: action.id, key: action.key, body: action.body });
      const error = fail(action, sent.length);
      if (error) throw error;
      return { projectSlug: "moonbase", slug: "anchor", version: 2 };
    },
  });
  held.onSettled((action) => settled.push(action.state));
  return { held, sent, settled, states: () => held.getSnapshot().map((a) => a.state) };
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

test("an action waits 5 s, then goes out once; the notice stays briefly afterwards", async () => {
  const { held, sent, settled, states } = store();
  const action = held.hold(take(3));
  expect(action).toMatchObject({ kind: "take", number: 3, state: "held", key: "key-1" });
  await vi.advanceTimersByTimeAsync(HOLD_MS - 1);
  expect(sent).toEqual([]);
  await vi.advanceTimersByTimeAsync(1);
  expect(sent).toEqual([{ id: action.id, key: "key-1", body: { kind: "picked", number: 3 } }]);
  expect(states()).toEqual(["done"]);
  expect(held.getSnapshot()[0]?.result).toEqual({
    projectSlug: "moonbase",
    slug: "anchor",
    version: 2,
  });
  expect(settled).toEqual(["done"]);
  await vi.advanceTimersByTimeAsync(DONE_MS);
  expect(held.getSnapshot()).toEqual([]);
  expect(sent).toHaveLength(1);
});

test("undo within the 5 s: nothing goes out, the action is gone and is returned", async () => {
  const { held, sent } = store();
  const action = held.hold(take(3));
  await vi.advanceTimersByTimeAsync(HOLD_MS - 100);
  expect(held.undo(action.id)).toMatchObject({ id: action.id, from: action.from });
  expect(held.getSnapshot()).toEqual([]);
  await vi.advanceTimersByTimeAsync(HOLD_MS * 2);
  expect(sent).toEqual([]);
  // After that (and for a sent action) there is nothing left to undo.
  expect(held.undo(action.id)).toBeUndefined();
  const sentAction = held.hold(take(4));
  await vi.advanceTimersByTimeAsync(HOLD_MS);
  expect(held.undo(sentAction.id)).toBeUndefined();
  expect(sent).toHaveLength(1);
});

test("`flush` sends everything held right away (leaving the page, signing out); nothing twice", async () => {
  const { held, sent } = store();
  held.hold(take(3));
  held.hold(keep(5));
  await held.flush();
  expect(sent.map((s) => s.key)).toEqual(["key-1", "key-2"]);
  // The timers afterwards send nothing again.
  await vi.advanceTimersByTimeAsync(HOLD_MS);
  expect(sent).toHaveLength(2);
  held.hold(take(6));
  await held.flush();
  expect(sent.at(-1)).toMatchObject({ key: "key-3" });
});

test("an error stays until dismissed; retry sends the same key", async () => {
  const conflict = Object.assign(new Error("The set is already decided"), {
    code: "set_decided",
  });
  const { held, sent, settled, states } = store((_, nth) => (nth === 1 ? conflict : undefined));
  const action = held.hold(take(3));
  await vi.advanceTimersByTimeAsync(HOLD_MS);
  expect(states()).toEqual(["failed"]);
  expect(held.getSnapshot()[0]?.error).toBe(conflict);
  expect(settled).toEqual(["failed"]);
  // It stays, even long afterwards; undo is no longer possible.
  await vi.advanceTimersByTimeAsync(DONE_MS * 10);
  expect(states()).toEqual(["failed"]);
  expect(held.undo(action.id)).toBeUndefined();

  await held.retry(action.id);
  expect(sent.map((s) => s.key)).toEqual(["key-1", "key-1"]);
  expect(states()).toEqual(["done"]);
  expect(settled).toEqual(["failed", "done"]);

  // A second error, dismissed this time.
  const { held: other, states: otherStates } = store(() => new TypeError("Failed to fetch"));
  const lost = other.hold(take(3));
  await vi.advanceTimersByTimeAsync(HOLD_MS);
  expect(otherStates()).toEqual(["failed"]);
  other.dismiss(lost.id);
  expect(other.getSnapshot()).toEqual([]);
});

test("a held or sending action cannot be dismissed; `clear` forgets everything without sending", async () => {
  const { held, sent } = store();
  const action = held.hold(take(3));
  held.dismiss(action.id);
  expect(held.getSnapshot()).toHaveLength(1);
  held.clear();
  expect(held.getSnapshot()).toEqual([]);
  await vi.advanceTimersByTimeAsync(HOLD_MS);
  expect(sent).toEqual([]);
});

test("decisions hide their set until they fail; keep does not count for that but shows the candidate", async () => {
  const { held } = store((action) => (action.number === 4 ? new Error("no") : undefined));
  held.hold(take(3));
  held.hold(take(4, { ...SET, id: "set2" }));
  held.hold(keep(5));
  expect([...decidingSetIds(held.getSnapshot())]).toEqual(["set1", "set2"]);
  expect([...keepingNumbers(held.getSnapshot(), "set1")]).toEqual([5]);
  expect([...keepingNumbers(held.getSnapshot(), "set2")]).toEqual([]);
  await vi.advanceTimersByTimeAsync(HOLD_MS);
  // Once arrived the set stays hidden (the list is reloading); once failed it no longer is.
  expect([...decidingSetIds(held.getSnapshot())]).toEqual(["set1"]);
});

test("a second decision on the same set replaces the held one (double click, changed mind): only the last goes out", async () => {
  const { held, sent } = store();
  const first = held.hold(take(3));
  held.hold(keep(5));
  held.hold(take(3));
  const last = held.hold(take(4));
  // Another set has its own held decision.
  held.hold(take(2, { ...SET, id: "set2" }));
  expect(
    held.getSnapshot().map((a) => [a.target.kind === "set" ? a.target.id : "", a.kind, a.number]),
  ).toEqual([
    ["set1", "keep", 5],
    ["set1", "take", 4],
    ["set2", "take", 2],
  ]);
  expect(held.undo(first.id)).toBeUndefined();
  await vi.advanceTimersByTimeAsync(HOLD_MS);
  expect(sent.map((s) => s.body)).toEqual([
    { ids: ["set1-v5"], target: { kind: "new-asset", name: "anchor_5" } },
    { kind: "picked", number: 4 },
    { kind: "picked", number: 2 },
  ]);
  // Once the first has gone out, a new one is a separate decision that replaces it on the server.
  held.hold(take(6));
  expect(held.getSnapshot().find((a) => a.id === last.id)?.state).toBe("done");
  await vi.advanceTimersByTimeAsync(HOLD_MS);
  expect(sent.at(-1)?.body).toEqual({ kind: "picked", number: 6 });
});

test("`flush` also waits for an action already in flight (otherwise signing out would win the race)", async () => {
  let release = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const held = createHeldStore({
    send: async () => {
      await gate;
      return undefined;
    },
  });
  held.hold(take(3));
  await vi.advanceTimersByTimeAsync(HOLD_MS);
  expect(held.getSnapshot().map((a) => a.state)).toEqual(["sending"]);
  let flushed = false;
  const flushing = held.flush().then(() => {
    flushed = true;
  });
  await vi.advanceTimersByTimeAsync(100);
  expect(flushed).toBe(false);
  release();
  await flushing;
  expect(held.getSnapshot().map((a) => a.state)).toEqual(["done"]);
});

test("`claim`: when another person signs in in this tab, the store forgets everything without sending", async () => {
  const { held, sent } = store();
  held.claim("u-alex");
  held.hold(take(3));
  // The same person (the session expired, they sign in again) keeps their actions.
  held.claim("u-alex");
  expect(held.getSnapshot()).toHaveLength(1);
  held.claim("u-sam");
  expect(held.getSnapshot()).toEqual([]);
  await vi.advanceTimersByTimeAsync(HOLD_MS);
  expect(sent).toEqual([]);
});

const seen = (slug = "moonbase", until = "2026-01-01T00:00:00.000Z"): HeldInput => ({
  kind: "seen",
  target: { kind: "project", slug, name: "Moonbase" },
  body: { until },
  from: `/p/${slug}`,
});

test('"seen all" goes out after 5 s like a verdict, can be undone and replaces itself', async () => {
  const { held, sent, states } = store();
  const first = held.hold(seen());
  held.hold(seen("moonbase", "2026-01-02T00:00:00.000Z"));
  expect(held.getSnapshot()).toHaveLength(1);
  expect(held.getSnapshot()[0]?.id).not.toBe(first.id);
  expect([...seenProjectSlugs(held.getSnapshot())]).toEqual(["moonbase"]);

  const undone = held.undo(held.getSnapshot()[0]?.id ?? 0);
  expect(undone?.kind).toBe("seen");
  expect(seenProjectSlugs(held.getSnapshot()).size).toBe(0);
  await vi.advanceTimersByTimeAsync(HOLD_MS);
  expect(sent).toEqual([]);

  held.hold(seen());
  await vi.advanceTimersByTimeAsync(HOLD_MS);
  expect(sent).toHaveLength(1);
  expect(sent[0]?.body).toEqual({ until: "2026-01-01T00:00:00.000Z" });
  expect(states()).toEqual(["done"]);
});

test('"seen all" does not replace a set decision and vice versa; an error lifts the hiding', async () => {
  const { held, states } = store((action) =>
    action.kind === "seen" ? new Error("no") : undefined,
  );
  held.hold(take(1));
  held.hold(seen());
  expect(held.getSnapshot()).toHaveLength(2);
  expect(decidingSetIds(held.getSnapshot())).toEqual(new Set([SET.id]));
  await vi.advanceTimersByTimeAsync(HOLD_MS);
  expect(states()).toEqual(["done", "failed"]);
  expect(seenProjectSlugs(held.getSnapshot()).size).toBe(0);
});

test("approving and rejecting a version (ADR 0025): one replaces the other on the same asset, not on another; the name is the asset's", async () => {
  const { held, sent } = store();
  const status = (id: string, kind: "approve" | "reject"): HeldInput => ({
    kind,
    target: {
      kind: "asset",
      id,
      projectSlug: "moonbase",
      slug: id,
      name: `Asset ${id}`,
      version: 2,
    },
    body: { status: kind === "approve" ? "approved" : "rejected" },
    from: "/p/moonbase",
    verdictOn: { assetId: id, judges: true },
  });
  held.hold(status("a1", "approve"));
  held.hold(status("a1", "reject"));
  held.hold(status("a2", "approve"));
  held.hold(take(1));
  expect(held.getSnapshot().map((a) => [a.kind, targetName(a.target)])).toEqual([
    ["reject", "Asset a1"],
    ["approve", "Asset a2"],
    ["take", "Anchor run"],
  ]);
  await vi.advanceTimersByTimeAsync(HOLD_MS);
  expect(sent.map((s) => s.body)).toEqual([
    { status: "rejected" },
    { status: "approved" },
    { kind: "picked", number: 1 },
  ]);
});

/** A cast verdict on `assetId`: approve (version), none fits or take (the asset's run). */
const verdict = (assetId: string, kind: "approve" | "none" | "take", judges = true): HeldInput => ({
  kind,
  target:
    kind === "approve"
      ? {
          kind: "asset",
          id: assetId,
          projectSlug: "moonbase",
          slug: assetId,
          name: assetId,
          version: 1,
        }
      : {
          kind: "set",
          id: `run-${assetId}`,
          projectSlug: "moonbase",
          slug: `run-${assetId}`,
          name: "Run",
        },
  number: kind === "take" ? 2 : undefined,
  body: { verdict: kind, assetId },
  from: "/p/moonbase",
  verdictOn: { assetId, judges },
});

test("cast verdicts replace each other per asset, even on different targets: pass, then none fits sends only none fits", async () => {
  const { held, sent } = store();
  held.hold(verdict("a1", "approve"));
  held.hold(verdict("a1", "none"));
  expect(held.getSnapshot().map((a) => a.kind)).toEqual(["none"]);
  await vi.advanceTimersByTimeAsync(HOLD_MS);
  expect(sent.map((s) => s.body)).toEqual([{ verdict: "none", assetId: "a1" }]);
});

test("take, then pass sends only pass, even when take does not judge the asset (raw set)", async () => {
  const { held, sent } = store();
  held.hold(verdict("a1", "take", false));
  held.hold(verdict("a1", "approve"));
  await vi.advanceTimersByTimeAsync(HOLD_MS);
  expect(sent.map((s) => s.body)).toEqual([{ verdict: "approve", assetId: "a1" }]);
});

test("verdicts on two assets both go out; decisions from the set page still replace per set", async () => {
  const { held, sent } = store();
  held.hold(verdict("a1", "approve"));
  held.hold(verdict("a2", "none"));
  held.hold(take(1));
  held.hold(take(2, { ...SET, id: "set2" }));
  held.hold(take(3));
  expect(held.getSnapshot().map((a) => a.body)).toEqual([
    { verdict: "approve", assetId: "a1" },
    { verdict: "none", assetId: "a2" },
    { kind: "picked", number: 2 },
    { kind: "picked", number: 3 },
  ]);
  await vi.advanceTimersByTimeAsync(HOLD_MS);
  expect(sent).toHaveLength(4);
});

test("a verdict replaces both a held decision on the same set and a held verdict on the same asset", async () => {
  const { held, sent } = store();
  held.hold(verdict("a1", "approve"));
  // A decision from the set page (without a cast verdict) is held on the same run.
  held.hold(take(1, { ...SET, id: "run-a1" }));
  expect(held.getSnapshot()).toHaveLength(2);
  held.hold(verdict("a1", "none"));
  await vi.advanceTimersByTimeAsync(HOLD_MS);
  expect(sent.map((s) => s.body)).toEqual([{ verdict: "none", assetId: "a1" }]);
});

test("notices: of several held ones only the newest shows, with the count of the rest; failed ones always show; otherwise the newest sending or arrived one", () => {
  const action = (id: number, state: HeldAction["state"]): HeldAction => ({
    ...take(id),
    id,
    key: `k${id}`,
    state,
  });
  const view = (actions: HeldAction[]) => noticesOf(actions).map((n) => [n.action.id, n.more]);
  expect(view([])).toEqual([]);
  expect(view([action(1, "held")])).toEqual([[1, 0]]);
  expect(
    view([
      action(1, "done"),
      action(2, "failed"),
      action(3, "held"),
      action(4, "sending"),
      action(5, "held"),
    ]),
  ).toEqual([
    [2, 0],
    [5, 1],
  ]);
  expect(view([action(1, "done"), action(2, "sending"), action(3, "failed")])).toEqual([
    [2, 0],
    [3, 0],
  ]);
  // At most MAX_FAILED_NOTICES failed ones: the newest; the oldest shown counts the hidden older ones.
  const failed = Array.from({ length: MAX_FAILED_NOTICES + 2 }, (_, i) => action(i + 1, "failed"));
  expect(view([...failed, action(9, "held")])).toEqual([
    [3, 2],
    [4, 0],
    [5, 0],
    [9, 0],
  ]);
});
