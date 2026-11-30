import { afterEach, expect, test } from "vitest";
import { createResumeStore, fingerprint, MAX_AGE_MS } from "./lib/resume-store";

afterEach(() => localStorage.clear());

const store = (userId = "u1", now?: () => number) => createResumeStore({ userId, now });

test("ein Upload wird im Speicher gemerkt und überlebt ein neues Store-Objekt über localStorage", () => {
  store().set("a.bin:100", "/uploads/u1");
  expect(Object.keys(localStorage)).toEqual(["kiste.user.u1.upload.a.bin:100"]);
  // Neu geladene Seite: ein frischer Store liest aus localStorage.
  const reloaded = store();
  expect(reloaded.get("a.bin:100")).toBe("/uploads/u1");
  reloaded.delete("a.bin:100");
  expect(store().get("a.bin:100")).toBeUndefined();
});

test("ohne localStorage (gesperrt, voll) bleibt der Stand im Speicher der Seite", () => {
  const broken = () => {
    throw new DOMException("gesperrt", "SecurityError");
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
      throw new DOMException("voll", "QuotaExceededError");
    },
  } as unknown as Storage;
  const second = createResumeStore({ userId: "u1", storage: () => full });
  second.set("b", "/uploads/u2");
  expect(second.get("b")).toBe("/uploads/u2");
  second.delete("b");
  expect(second.get("b")).toBeUndefined();
});

test("Einträge verfallen, bevor der Server den Upload verwirft", () => {
  let now = 1_000_000;
  const s = store("u1", () => now);
  s.set("a", "/uploads/u1");
  now += MAX_AGE_MS - 1;
  expect(s.get("a")).toBe("/uploads/u1");
  now += 2;
  expect(s.get("a")).toBeUndefined();
  expect(localStorage.length).toBe(0);
});

test("beim Speichern werden abgelaufene und kaputte Einträge aller Benutzer aufgeräumt; gültige anderer und Fremdes bleiben", () => {
  let now = 1_000_000;
  const mine = store("u1", () => now);
  const theirs = store("u2", () => now);
  mine.set("alt", "/uploads/old");
  theirs.set("alt", "/uploads/old-u2");
  localStorage.setItem("kiste.user.u2.upload.kaputt", "{nicht json");
  localStorage.setItem("theme", "dark");
  now += MAX_AGE_MS + 1;
  theirs.set("frisch", "/uploads/fresh-u2");
  mine.set("neu", "/uploads/new");

  expect(Object.keys(localStorage).sort()).toEqual([
    "kiste.user.u1.upload.neu",
    "kiste.user.u2.upload.frisch",
    "theme",
  ]);
});

test("ein Eintrag mit falscher Form wird ignoriert", () => {
  localStorage.setItem("kiste.user.u1.upload.x", JSON.stringify({ url: 5 }));
  expect(store().get("x")).toBeUndefined();
});

test("die alten Schlüssel ohne Benutzer werden beim ersten Zugriff gelöscht und von niemandem übernommen", () => {
  const old = JSON.stringify({ url: "/uploads/fremd", at: Date.now() });
  localStorage.setItem("kiste.upload.a.bin:100", old);
  localStorage.setItem("kiste.upload.b", old);
  localStorage.setItem("theme", "dark");

  const s = store();
  expect(s.get("a.bin:100")).toBeUndefined();
  expect(Object.keys(localStorage)).toEqual(["theme"]);
  expect(s.entries()).toEqual([]);
});

test("zwei Benutzer: keiner liest die Einträge des anderen, und `clear` löscht nur die eigenen", () => {
  // Dateinamen dürfen Punkte, Doppelpunkte und Schrägstriche haben; die Kennung beginnt mit dem Dateinamen.
  const key = "a.b:c/d:9000000:1:abc:def";
  const a = store("ua");
  const b = store("ub");
  a.set(key, "/uploads/u1");
  a.set("zweite", "/uploads/u2");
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
    ["zweite", "/uploads/u2"],
  ]);
  expect(store("ub").entries()).toEqual([[key, "/uploads/u3"]]);

  // Abmelden von A: Seine Resume-Einträge sind weg, auch die im Speicher der Seite; die von B bleiben, ebenso
  // „Zuletzt angesehen“ und der Stand des früheren Eingangs von A.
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

test("fingerprint: gleiche Datei gleich, jeder Unterschied in Name, Größe, Zeit oder Rand ändert sie", async () => {
  const base = await fingerprint(file("x".repeat(200_000)));
  expect(await fingerprint(file("x".repeat(200_000)))).toBe(base);
  expect(await fingerprint(file("x".repeat(200_000), "b.bin"))).not.toBe(base);
  expect(await fingerprint(file("x".repeat(200_001)))).not.toBe(base);
  expect(await fingerprint(file("x".repeat(200_000), "a.bin", 2))).not.toBe(base);
  // Anfang und Ende gehen ein, die Mitte (nicht abgetastet) nicht.
  expect(await fingerprint(file(`y${"x".repeat(199_999)}`))).not.toBe(base);
  expect(await fingerprint(file(`${"x".repeat(199_999)}y`))).not.toBe(base);
  const middle = `${"x".repeat(100_000)}y${"x".repeat(99_999)}`;
  expect(await fingerprint(file(middle))).toBe(base);
});

test("fingerprint einer leeren und einer kleinen Datei", async () => {
  expect(await fingerprint(file(""))).toMatch(/^a\.bin:0:1:/);
  expect(await fingerprint(file("abc"))).toMatch(/^a\.bin:3:1:/);
});
