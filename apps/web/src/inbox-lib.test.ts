import { expect, test } from "vitest";
import { buildThreads } from "@/lib/comments";
import {
  dayGroup,
  entryTime,
  feedbackThreads,
  groupByDay,
  type InboxEntry,
  isNew,
  loadSeen,
  markSeen,
  moveSelection,
  neighbourRef,
  nextOpenSet,
  parseInboxSearch,
  SEEN_MAX,
  saveSeen,
  selectEntry,
  visibleReasons,
} from "@/lib/inbox";
import { comment } from "./test-comments";

/** Mittags nach Ortszeit, damit „heute“ in jeder Zeitzone stimmt. */
const NOW = new Date(2026, 9, 20, 12, 0);
const local = (day: number, hour: number, minute = 0) =>
  new Date(2026, 9, day, hour, minute).toISOString();

test("parseInboxSearch: nur bekannte Werte, jeder Schlüssel steht im Ergebnis", () => {
  expect(parseInboxSearch({})).toEqual({
    side: undefined,
    project: undefined,
    type: undefined,
    entry: undefined,
  });
  expect(
    parseInboxSearch({
      side: "agents",
      project: " space-boys ",
      type: "image",
      entry: "space-boys/anker",
    }),
  ).toEqual({ side: "agents", project: "space-boys", type: "image", entry: "space-boys/anker" });
  // „Wartet auf dich“ ist der Standard und bleibt aus der Adresse; Unbekanntes fällt weg; der Router liest `?project=2024` als Zahl.
  expect(
    parseInboxSearch({ side: "me", type: "sound", entry: "ohne-schraegstrich", project: 2024 }),
  ).toEqual({ side: undefined, project: "2024", type: undefined, entry: undefined });
});

test("dayGroup: ab Mitternacht ist es heute, davor gestern, davor früher; die Zukunft zählt als heute", () => {
  expect(dayGroup(local(20, 0, 0), NOW)).toBe("today");
  expect(dayGroup(local(19, 23, 59), NOW)).toBe("yesterday");
  expect(dayGroup(local(19, 0, 0), NOW)).toBe("yesterday");
  expect(dayGroup(local(18, 23, 59), NOW)).toBe("earlier");
  // Eine Uhr, die vorgeht, soll den Eintrag nicht verstecken.
  expect(dayGroup(local(21, 3), NOW)).toBe("today");
});

test("groupByDay: Heute, Gestern, Früher; leere Gruppen fehlen, die Reihenfolge bleibt", () => {
  const entries = [
    { id: "a", changedAt: local(20, 11, 48) },
    { id: "b", changedAt: local(20, 0, 0) },
    { id: "c", changedAt: local(19, 23, 59) },
    { id: "d", changedAt: local(18, 23, 59) },
    { id: "e", changedAt: local(1, 9) },
  ];
  const ids = (list: typeof entries) =>
    groupByDay(list, NOW).map((g) => [g.group, g.entries.map((e) => e.id)]);

  expect(ids(entries)).toEqual([
    ["today", ["a", "b"]],
    ["yesterday", ["c"]],
    ["earlier", ["d", "e"]],
  ]);
  expect(ids(entries.slice(3))).toEqual([["earlier", ["d", "e"]]]);
  expect(groupByDay([], NOW)).toEqual([]);
});

test("entryTime: heute relativ, gestern die Uhrzeit, früher der Tag", () => {
  expect(entryTime(local(20, 11, 48), "en", NOW)).toBe("12 minutes ago");
  expect(entryTime(local(19, 17, 12), "en", NOW)).toMatch(/^5:12/);
  expect(entryTime(local(14, 9), "en", NOW)).toBe("Oct 14");
  expect(entryTime(local(14, 9), "de", NOW)).toBe("14. Okt.");
});

test("visibleReasons: „Neue Version“ entfällt, wo der Eintrag zugleich behobenes Feedback meldet", () => {
  expect(visibleReasons(["review", "fix_reported"])).toEqual(["fix_reported"]);
  expect(visibleReasons(["review", "mentioned"])).toEqual(["review", "mentioned"]);
  expect(visibleReasons(["fix_reported"])).toEqual(["fix_reported"]);
  expect(visibleReasons(["open_thread", "rejected"])).toEqual(["open_thread", "rejected"]);
});

test("selectEntry: der gewünschte Eintrag, sonst der bisherige, sonst der erste", () => {
  const refs = ["p/a", "p/b", "p/c"];
  expect(selectEntry([], "p/a", undefined)).toBeUndefined();
  expect(selectEntry(refs, undefined, undefined)).toBe("p/a");
  expect(selectEntry(refs, "p/b", undefined)).toBe("p/b");
  // Ein Wunsch, den es in der Liste nicht gibt (alter Link), führt zum ersten.
  expect(selectEntry(refs, "p/x", undefined)).toBe("p/a");
  // Kommt oben etwas Neues dazu, bleibt, was man gerade liest.
  expect(selectEntry(["p/new", ...refs], undefined, { ref: "p/a", index: 0 })).toBe("p/a");
  // Ein ausdrücklicher Wunsch geht vor.
  expect(selectEntry(refs, "p/c", { ref: "p/a", index: 0 })).toBe("p/c");
});

test("selectEntry: verschwindet der gewählte Eintrag, rückt der nächste nach, der letzte fällt auf den vorigen zurück", () => {
  expect(selectEntry(["p/b", "p/c"], undefined, { ref: "p/a", index: 0 })).toBe("p/b");
  expect(selectEntry(["p/a", "p/c"], "p/b", { ref: "p/b", index: 1 })).toBe("p/c");
  expect(selectEntry(["p/a", "p/b"], "p/c", { ref: "p/c", index: 2 })).toBe("p/b");
});

test("moveSelection: ein Eintrag weiter oder zurück, an den Enden bleibt es stehen", () => {
  const refs = ["p/a", "p/b", "p/c"];
  expect(moveSelection(refs, "p/a", 1)).toBe("p/b");
  expect(moveSelection(refs, "p/b", -1)).toBe("p/a");
  expect(moveSelection(refs, "p/a", -1)).toBe("p/a");
  expect(moveSelection(refs, "p/c", 1)).toBe("p/c");
});

test("isNew und markSeen: neu ist ein Eintrag, bis man ihn mit seinem jetzigen Stand gesehen hat", () => {
  const entry = { assetId: "a1", changedAt: "2026-10-20T10:00:00.000Z" };
  expect(isNew({}, "me", entry)).toBe(true);

  const seen = markSeen({}, "me", entry);
  expect(isNew(seen, "me", entry)).toBe(false);
  // Eine spätere Änderung macht ihn wieder neu; die andere Seite zählt für sich.
  expect(isNew(seen, "me", { ...entry, changedAt: "2026-10-20T11:00:00.000Z" })).toBe(true);
  expect(isNew(seen, "agents", entry)).toBe(true);
  // Was schon gesehen ist, ändert nichts (dasselbe Objekt, React rendert nicht neu).
  expect(markSeen(seen, "me", entry)).toBe(seen);
});

test("markSeen: behält höchstens SEEN_MAX Einträge, die jüngsten", () => {
  const stamp = (i: number) => new Date(Date.UTC(2026, 0, 1, 0, i)).toISOString();
  let seen = {};
  for (let i = 0; i <= SEEN_MAX; i++) {
    seen = markSeen(seen, "me", { assetId: `a${i}`, changedAt: stamp(i) });
  }
  expect(Object.keys(seen)).toHaveLength(SEEN_MAX);
  // Der älteste ist weg und damit wieder neu, der jüngste bleibt.
  expect(isNew(seen, "me", { assetId: "a0", changedAt: stamp(0) })).toBe(true);
  expect(isNew(seen, "me", { assetId: `a${SEEN_MAX}`, changedAt: stamp(SEEN_MAX) })).toBe(false);
});

test("loadSeen und saveSeen: der Stand liegt im localStorage; ein kaputter oder gesperrter Speicher ist eine leere Liste", () => {
  localStorage.clear();
  expect(loadSeen("u1")).toEqual({});
  saveSeen("u1", { "me:a1": "2026-10-20T10:00:00.000Z" });
  expect(loadSeen("u1")).toEqual({ "me:a1": "2026-10-20T10:00:00.000Z" });

  // Fremde Inhalte unter dem Schlüssel: nur Text-Paare zählen.
  localStorage.setItem("kiste.user.u1.inbox.seen", JSON.stringify({ "me:a1": "x", "me:a2": 5 }));
  expect(loadSeen("u1")).toEqual({ "me:a1": "x" });
  localStorage.setItem("kiste.user.u1.inbox.seen", "{kaputt");
  expect(loadSeen("u1")).toEqual({});

  const locked = {
    getItem: () => {
      throw new Error("gesperrt");
    },
    setItem: () => {
      throw new Error("gesperrt");
    },
    removeItem: () => {
      throw new Error("gesperrt");
    },
  } as unknown as Storage;
  expect(loadSeen("u1", locked)).toEqual({});
  expect(() => saveSeen("u1", { "me:a1": "x" }, locked)).not.toThrow();
  localStorage.clear();
});

test("loadSeen und saveSeen: je Benutzer getrennt; der alte Schlüssel ohne Benutzer wird gelöscht und nicht übernommen", () => {
  localStorage.clear();
  localStorage.setItem("kiste.inbox.seen", JSON.stringify({ "me:a1": "2026-10-20T10:00:00.000Z" }));
  expect(loadSeen("u2")).toEqual({});
  expect(localStorage.getItem("kiste.inbox.seen")).toBeNull();

  saveSeen("u1", { "me:a1": "x" });
  saveSeen("u2", { "me:a2": "y" });
  expect(loadSeen("u1")).toEqual({ "me:a1": "x" });
  expect(loadSeen("u2")).toEqual({ "me:a2": "y" });
  expect(loadSeen("u3")).toEqual({});
  expect(Object.keys(localStorage).sort()).toEqual([
    "kiste.user.u1.inbox.seen",
    "kiste.user.u2.inbox.seen",
  ]);
  localStorage.clear();
});

test("feedbackThreads: meine und erwähnende Threads; offene und die in der aktuellen Version erledigten", () => {
  const me = { id: "u1", handle: "rainer" };
  const bot = { id: "u2", handle: "comfy-bot", name: "ComfyUI", kind: "agent" } as const;
  const mara = { id: "u3", handle: "mara", name: "Mara", kind: "human" } as const;
  const rainer = { ...me, name: "Rainer", kind: "human" } as const;
  const comments = [
    // mein Thread, vom Agenten in v2 erledigt
    comment("a", "c1", {
      author: rainer,
      state: "resolved",
      resolvedBy: bot,
      resolvedInVersion: 2,
    }),
    // mein offener Thread an v1
    comment("a", "c2", { author: rainer }),
    // erledigt in einer älteren Version: nicht mehr von Belang
    comment("a", "c3", {
      author: rainer,
      state: "resolved",
      resolvedBy: bot,
      resolvedInVersion: 1,
    }),
    // fremd, erwähnt mich: offen
    comment("a", "c4", { author: mara, mentions: ["rainer"] }),
    // fremd, ohne mich
    comment("a", "c5", { author: mara }),
    // fremd; erst die Antwort erwähnt mich
    comment("a", "c6", { author: mara }),
    comment("a", "c7", { author: bot, parentId: "c6", mentions: ["rainer"] }),
  ];
  const threads = buildThreads(comments);
  const ids = (list: ReturnType<typeof feedbackThreads>) => list.map((t) => t.root.id);

  expect(ids(feedbackThreads(threads, me, 2))).toEqual(["c1", "c2", "c4", "c6"]);
  // „Wartet auf Agenten“ zeigt nur, was offen ist.
  expect(ids(feedbackThreads(threads, me, 2, { openOnly: true }))).toEqual(["c2", "c4", "c6"]);
  expect(feedbackThreads(threads, undefined, 2)).toEqual([]);
});

test("nextOpenSet: das nächste Set, das auf ein Urteil wartet, zuerst im selben Projekt; das eigene und andere Gründe nie", () => {
  const entry = (assetId: string, projectSlug: string, reason: InboxEntry["reasons"][number]) =>
    ({ assetId, projectSlug, reasons: [reason] }) as InboxEntry;
  const entries = [
    entry("review", "b", "review"),
    entry("other", "b", "candidates"),
    entry("self", "a", "candidates"),
    entry("mention", "a", "mentioned"),
    entry("same", "a", "candidates"),
  ];
  expect(nextOpenSet(entries, { id: "self", projectSlug: "a" })?.assetId).toBe("same");
  expect(nextOpenSet(entries, { id: "same", projectSlug: "c" })?.assetId).toBe("other");
  expect(nextOpenSet(entries.slice(2, 4), { id: "self", projectSlug: "a" })).toBeUndefined();
});

test("neighbourRef: der Eintrag nach dem entschiedenen, sonst der davor; allein oder unbekannt gibt es keinen", () => {
  const refs = ["p/a", "p/b", "p/c"];
  expect(neighbourRef(refs, "p/a")).toBe("p/b");
  expect(neighbourRef(refs, "p/b")).toBe("p/c");
  expect(neighbourRef(refs, "p/c")).toBe("p/b");
  expect(neighbourRef(["p/a"], "p/a")).toBeUndefined();
  expect(neighbourRef(refs, "p/x")).toBeUndefined();
});
