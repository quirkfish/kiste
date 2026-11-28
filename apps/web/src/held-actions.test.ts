// Der Speicher zurückgehaltener Aktionen (ADR 0020, #294) mit falscher Uhr: 5 s Rückhalt, Rückgängig ohne Spuren, sofortiges
// Senden beim Verlassen der Seite, derselbe `Idempotency-Key` beim zweiten Versuch und die Hinweise danach.
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
  createHeldStore,
  DONE_MS,
  decidingSetIds,
  type HeldAction,
  type HeldInput,
  HOLD_MS,
  keepingNumbers,
  seenProjectSlugs,
} from "@/lib/held-actions";

const SET = { id: "set1", projectSlug: "space-boys", slug: "anker-lauf", name: "Anker-Lauf" };
const take = (number: number, set = SET): HeldInput => ({
  kind: "take",
  target: { kind: "set", ...set },
  number,
  body: { kind: "picked", number },
  from: "/?entry=space-boys/anker-lauf",
});
const keep = (number: number): HeldInput => ({
  kind: "keep",
  target: { kind: "set", ...SET },
  number,
  body: { ids: [`set1-v${number}`], target: { kind: "new-asset", name: `anker_${number}` } },
  from: "/p/space-boys/sets/anker-lauf",
});

/** Ein Speicher, dessen `send` mitschreibt und mit `fail` scheitert. */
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
      return { projectSlug: "space-boys", slug: "anker", version: 2 };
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

test("eine Aktion wartet 5 s, dann geht sie einmal raus; der Hinweis steht danach noch kurz", async () => {
  const { held, sent, settled, states } = store();
  const action = held.hold(take(3));
  expect(action).toMatchObject({ kind: "take", number: 3, state: "held", key: "key-1" });
  await vi.advanceTimersByTimeAsync(HOLD_MS - 1);
  expect(sent).toEqual([]);
  await vi.advanceTimersByTimeAsync(1);
  expect(sent).toEqual([{ id: action.id, key: "key-1", body: { kind: "picked", number: 3 } }]);
  expect(states()).toEqual(["done"]);
  expect(held.getSnapshot()[0]?.result).toEqual({
    projectSlug: "space-boys",
    slug: "anker",
    version: 2,
  });
  expect(settled).toEqual(["done"]);
  await vi.advanceTimersByTimeAsync(DONE_MS);
  expect(held.getSnapshot()).toEqual([]);
  expect(sent).toHaveLength(1);
});

test("Rückgängig innerhalb der 5 s: nichts geht raus, die Aktion ist weg und kommt zurück", async () => {
  const { held, sent } = store();
  const action = held.hold(take(3));
  await vi.advanceTimersByTimeAsync(HOLD_MS - 100);
  expect(held.undo(action.id)).toMatchObject({ id: action.id, from: action.from });
  expect(held.getSnapshot()).toEqual([]);
  await vi.advanceTimersByTimeAsync(HOLD_MS * 2);
  expect(sent).toEqual([]);
  // Danach (und für eine gesendete Aktion) gibt es nichts mehr zurückzunehmen.
  expect(held.undo(action.id)).toBeUndefined();
  const sentAction = held.hold(take(4));
  await vi.advanceTimersByTimeAsync(HOLD_MS);
  expect(held.undo(sentAction.id)).toBeUndefined();
  expect(sent).toHaveLength(1);
});

test("`flush` schickt alles, was wartet, sofort (Seite verlassen, Abmelden); nichts doppelt", async () => {
  const { held, sent } = store();
  held.hold(take(3));
  held.hold(keep(5));
  await held.flush();
  expect(sent.map((s) => s.key)).toEqual(["key-1", "key-2"]);
  // Die Fristen danach schicken nichts noch einmal.
  await vi.advanceTimersByTimeAsync(HOLD_MS);
  expect(sent).toHaveLength(2);
  held.hold(take(6));
  await held.flush();
  expect(sent.at(-1)).toMatchObject({ key: "key-3" });
});

test("ein Fehler bleibt stehen, bis man ihn schließt; Erneut versuchen schickt denselben Schlüssel", async () => {
  const conflict = Object.assign(new Error("Das Set ist schon entschieden"), {
    code: "set_decided",
  });
  const { held, sent, settled, states } = store((_, nth) => (nth === 1 ? conflict : undefined));
  const action = held.hold(take(3));
  await vi.advanceTimersByTimeAsync(HOLD_MS);
  expect(states()).toEqual(["failed"]);
  expect(held.getSnapshot()[0]?.error).toBe(conflict);
  expect(settled).toEqual(["failed"]);
  // Er bleibt, auch lange danach; Rückgängig gibt es nicht mehr.
  await vi.advanceTimersByTimeAsync(DONE_MS * 10);
  expect(states()).toEqual(["failed"]);
  expect(held.undo(action.id)).toBeUndefined();

  await held.retry(action.id);
  expect(sent.map((s) => s.key)).toEqual(["key-1", "key-1"]);
  expect(states()).toEqual(["done"]);
  expect(settled).toEqual(["failed", "done"]);

  // Ein zweiter Fehler, diesmal geschlossen.
  const { held: other, states: otherStates } = store(() => new TypeError("Failed to fetch"));
  const lost = other.hold(take(3));
  await vi.advanceTimersByTimeAsync(HOLD_MS);
  expect(otherStates()).toEqual(["failed"]);
  other.dismiss(lost.id);
  expect(other.getSnapshot()).toEqual([]);
});

test("eine wartende oder laufende Aktion lässt sich nicht schließen; `clear` vergisst alles ohne zu senden", async () => {
  const { held, sent } = store();
  const action = held.hold(take(3));
  held.dismiss(action.id);
  expect(held.getSnapshot()).toHaveLength(1);
  held.clear();
  expect(held.getSnapshot()).toEqual([]);
  await vi.advanceTimersByTimeAsync(HOLD_MS);
  expect(sent).toEqual([]);
});

test("Entscheidungen blenden ihr Set aus, bis sie scheitern; Behalten zählt dafür nicht, zeigt aber den Kandidaten", async () => {
  const { held } = store((action) => (action.number === 4 ? new Error("nein") : undefined));
  held.hold(take(3));
  held.hold(take(4, { ...SET, id: "set2" }));
  held.hold(keep(5));
  expect([...decidingSetIds(held.getSnapshot())]).toEqual(["set1", "set2"]);
  expect([...keepingNumbers(held.getSnapshot(), "set1")]).toEqual([5]);
  expect([...keepingNumbers(held.getSnapshot(), "set2")]).toEqual([]);
  await vi.advanceTimersByTimeAsync(HOLD_MS);
  // Angekommen bleibt das Set ausgeblendet (die Liste lädt gerade neu), gescheitert nicht mehr.
  expect([...decidingSetIds(held.getSnapshot())]).toEqual(["set1"]);
});

test("eine zweite Entscheidung am selben Set ersetzt die wartende (Doppelklick, umentschieden): Nur die letzte geht raus", async () => {
  const { held, sent } = store();
  const first = held.hold(take(3));
  held.hold(keep(5));
  held.hold(take(3));
  const last = held.hold(take(4));
  // An einem anderen Set wartet eine eigene Entscheidung.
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
    { ids: ["set1-v5"], target: { kind: "new-asset", name: "anker_5" } },
    { kind: "picked", number: 4 },
    { kind: "picked", number: 2 },
  ]);
  // Ist die erste schon raus, ist eine neue eine eigene Entscheidung, die sie am Server ersetzt.
  held.hold(take(6));
  expect(held.getSnapshot().find((a) => a.id === last.id)?.state).toBe("done");
  await vi.advanceTimersByTimeAsync(HOLD_MS);
  expect(sent.at(-1)?.body).toEqual({ kind: "picked", number: 6 });
});

test("`flush` wartet auch auf eine Aktion, die schon unterwegs ist (sonst gewönne das Abmelden das Rennen)", async () => {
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

test("`claim`: Meldet sich in diesem Tab eine andere Person an, vergisst der Speicher alles ohne zu senden", async () => {
  const { held, sent } = store();
  held.claim("u-rainer");
  held.hold(take(3));
  // Dieselbe Person (die Sitzung lief ab, sie meldet sich neu an) behält ihre Aktionen.
  held.claim("u-rainer");
  expect(held.getSnapshot()).toHaveLength(1);
  held.claim("u-anna");
  expect(held.getSnapshot()).toEqual([]);
  await vi.advanceTimersByTimeAsync(HOLD_MS);
  expect(sent).toEqual([]);
});

const seen = (slug = "kritzel", until = "2026-01-01T00:00:00.000Z"): HeldInput => ({
  kind: "seen",
  target: { kind: "project", slug, name: "Kritzel" },
  body: { until },
  from: `/p/${slug}`,
});

test("„Alles gesehen“ geht wie ein Urteil nach 5 s raus, lässt sich zurücknehmen und ersetzt sich selbst", async () => {
  const { held, sent, states } = store();
  const first = held.hold(seen());
  held.hold(seen("kritzel", "2026-01-02T00:00:00.000Z"));
  expect(held.getSnapshot()).toHaveLength(1);
  expect(held.getSnapshot()[0]?.id).not.toBe(first.id);
  expect([...seenProjectSlugs(held.getSnapshot())]).toEqual(["kritzel"]);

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

test("„Alles gesehen“ ersetzt keine Entscheidung an einem Set und umgekehrt; ein Fehler hebt die Sicht auf", async () => {
  const { held, states } = store((action) =>
    action.kind === "seen" ? new Error("nein") : undefined,
  );
  held.hold(take(1));
  held.hold(seen());
  expect(held.getSnapshot()).toHaveLength(2);
  expect(decidingSetIds(held.getSnapshot())).toEqual(new Set([SET.id]));
  await vi.advanceTimersByTimeAsync(HOLD_MS);
  expect(states()).toEqual(["done", "failed"]);
  expect(seenProjectSlugs(held.getSnapshot()).size).toBe(0);
});
