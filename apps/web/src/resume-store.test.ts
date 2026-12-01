import { afterEach, expect, test } from "vitest";
import { createResumeStore, fingerprint, MAX_AGE_MS } from "./lib/resume-store";

afterEach(() => localStorage.clear());

const store = (userId = "u1", now?: () => number) => createResumeStore({ userId, now });

test("an upload is remembered in memory and survives a new store object via localStorage", () => {
  store().set("a.bin:100", "/uploads/u1");
  expect(Object.keys(localStorage)).toEqual(["kiste.user.u1.upload.a.bin:100"]);
  // Reloaded page: a fresh store reads from localStorage.
  const reloaded = store();
  expect(reloaded.get("a.bin:100")).toBe("/uploads/u1");
  reloaded.delete("a.bin:100");
  expect(store().get("a.bin:100")).toBeUndefined();
});

test("without localStorage (blocked, full) the state stays in the page's memory", () => {
  const broken = () => {
    throw new DOMException("blocked", "SecurityError");
  };
  const first = createResumeStore({ userId: "u1", storage: broken });
  first.set("a", "/uploads/u1");
  expect(first.get("a")).toBe("/uploads/u1");
  expect(first.entries()).toEqual([["a", "/uploads/u1"]]);
  first.clear();
  expect(first.get("a")).toBeUndefined();

  const full = {
    length: 0,
    key: () => null,
    getItem: () => null,
    removeItem: () => {},
    setItem: () => {
      throw new DOMException("full", "QuotaExceededError");
    },
  } as unknown as Storage;
  const second = createResumeStore({ userId: "u1", storage: () => full });
  second.set("b", "/uploads/u2");
  expect(second.get("b")).toBe("/uploads/u2");
  second.delete("b");
  expect(second.get("b")).toBeUndefined();
});

test("entries expire before the server discards the upload", () => {
  let now = 1_000_000;
  const s = store("u1", () => now);
  s.set("a", "/uploads/u1");
  now += MAX_AGE_MS - 1;
  expect(s.get("a")).toBe("/uploads/u1");
  now += 2;
  expect(s.get("a")).toBeUndefined();
  expect(localStorage.length).toBe(0);
});

test("saving cleans up expired and broken entries of all users; valid ones of others and foreign keys stay", () => {
  let now = 1_000_000;
  const mine = store("u1", () => now);
  const theirs = store("u2", () => now);
  mine.set("old", "/uploads/old");
  theirs.set("old", "/uploads/old-u2");
  localStorage.setItem("kiste.user.u2.upload.broken", "{not json");
  localStorage.setItem("theme", "dark");
  now += MAX_AGE_MS + 1;
  theirs.set("fresh", "/uploads/fresh-u2");
  mine.set("new", "/uploads/new");

  expect(Object.keys(localStorage).sort()).toEqual([
    "kiste.user.u1.upload.new",
    "kiste.user.u2.upload.fresh",
    "theme",
  ]);
});

test("an entry with the wrong shape is ignored", () => {
  localStorage.setItem("kiste.user.u1.upload.x", JSON.stringify({ url: 5 }));
  expect(store().get("x")).toBeUndefined();
});

test("the old keys without a user are deleted on first access and taken over by nobody", () => {
  const old = JSON.stringify({ url: "/uploads/foreign", at: Date.now() });
  localStorage.setItem("kiste.upload.a.bin:100", old);
  localStorage.setItem("kiste.upload.b", old);
  localStorage.setItem("theme", "dark");

  const s = store();
  expect(s.get("a.bin:100")).toBeUndefined();
  expect(Object.keys(localStorage)).toEqual(["theme"]);
  expect(s.entries()).toEqual([]);
});

test("two users: neither reads the other's entries, and `clear` deletes only the own ones", () => {
  // File names may contain dots, colons and slashes; the key starts with the file name.
  const key = "a.b:c/d:9000000:1:abc:def";
  const a = store("ua");
  const b = store("ub");
  a.set(key, "/uploads/u1");
  a.set("second", "/uploads/u2");
  b.set(key, "/uploads/u3");

  expect(store("ua").get(key)).toBe("/uploads/u1");
  expect(store("ub").get(key)).toBe("/uploads/u3");
  expect(store("uc").get(key)).toBeUndefined();
  expect(
    store("ua")
      .entries()
      .sort(([x], [y]) => x.localeCompare(y)),
  ).toEqual([
    [key, "/uploads/u1"],
    ["second", "/uploads/u2"],
  ]);
  expect(store("ub").entries()).toEqual([[key, "/uploads/u3"]]);

  // A signs out: A's resume entries are gone, also those in the page's memory; B's stay, as do A's "recently viewed"
  // list and A's earlier inbox state.
  localStorage.setItem("kiste.user.ua.recent", "[]");
  localStorage.setItem("kiste.user.ua.inbox.seen", "{}");
  a.clear();
  expect(a.get(key)).toBeUndefined();
  expect(a.entries()).toEqual([]);
  expect(Object.keys(localStorage).sort()).toEqual([
    "kiste.user.ua.inbox.seen",
    "kiste.user.ua.recent",
    `kiste.user.ub.upload.${key}`,
  ]);
  expect(store("ub").get(key)).toBe("/uploads/u3");
});

const file = (content: string, name = "a.bin", lastModified = 1) =>
  new File([content], name, { lastModified });

test("fingerprint: same file, same fingerprint; any difference in name, size, time or edges changes it", async () => {
  const base = await fingerprint(file("x".repeat(200_000)));
  expect(await fingerprint(file("x".repeat(200_000)))).toBe(base);
  expect(await fingerprint(file("x".repeat(200_000), "b.bin"))).not.toBe(base);
  expect(await fingerprint(file("x".repeat(200_001)))).not.toBe(base);
  expect(await fingerprint(file("x".repeat(200_000), "a.bin", 2))).not.toBe(base);
  // Start and end count, the middle (not sampled) does not.
  expect(await fingerprint(file(`y${"x".repeat(199_999)}`))).not.toBe(base);
  expect(await fingerprint(file(`${"x".repeat(199_999)}y`))).not.toBe(base);
  const middle = `${"x".repeat(100_000)}y${"x".repeat(99_999)}`;
  expect(await fingerprint(file(middle))).toBe(base);
});

test("fingerprint of an empty and a small file", async () => {
  expect(await fingerprint(file(""))).toMatch(/^a\.bin:0:1:/);
  expect(await fingerprint(file("abc"))).toMatch(/^a\.bin:3:1:/);
});
