import { afterEach, expect, test } from "vitest";
import { createResumeStore, fingerprint, MAX_AGE_MS } from "./lib/resume-store";

afterEach(() => localStorage.clear());

test("ein Upload wird im Speicher gemerkt und überlebt ein neues Store-Objekt über localStorage", () => {
  createResumeStore().set("a.bin:100", "/uploads/u1");
  // Neu geladene Seite: ein frischer Store liest aus localStorage.
  const reloaded = createResumeStore();
  expect(reloaded.get("a.bin:100")).toBe("/uploads/u1");
  reloaded.delete("a.bin:100");
  expect(createResumeStore().get("a.bin:100")).toBeUndefined();
});

test("ohne localStorage (gesperrt, voll) bleibt der Stand im Speicher der Seite", () => {
  const broken = () => {
    throw new DOMException("gesperrt", "SecurityError");
  };
  const store = createResumeStore(broken);
  store.set("a", "/uploads/u1");
  expect(store.get("a")).toBe("/uploads/u1");

  const full = {
    length: 0,
    key: () => null,
    getItem: () => null,
    removeItem: () => {},
    setItem: () => {
      throw new DOMException("voll", "QuotaExceededError");
    },
  } as unknown as Storage;
  const second = createResumeStore(() => full);
  second.set("b", "/uploads/u2");
  expect(second.get("b")).toBe("/uploads/u2");
  second.delete("b");
  expect(second.get("b")).toBeUndefined();
});

test("Einträge verfallen, bevor der Server den Upload verwirft", () => {
  let now = 1_000_000;
  const store = createResumeStore(undefined, () => now);
  store.set("a", "/uploads/u1");
  now += MAX_AGE_MS - 1;
  expect(store.get("a")).toBe("/uploads/u1");
  now += 2;
  expect(store.get("a")).toBeUndefined();
  expect(localStorage.length).toBe(0);
});

test("beim Speichern werden abgelaufene und kaputte Einträge aufgeräumt, fremde bleiben", () => {
  let now = 1_000_000;
  const store = createResumeStore(undefined, () => now);
  store.set("alt", "/uploads/old");
  localStorage.setItem("kiste.upload.kaputt", "{nicht json");
  localStorage.setItem("theme", "dark");
  now += MAX_AGE_MS + 1;
  store.set("neu", "/uploads/new");

  expect(Object.keys(localStorage).sort()).toEqual(["kiste.upload.neu", "theme"]);
});

test("ein Eintrag mit falscher Form wird ignoriert", () => {
  localStorage.setItem("kiste.upload.x", JSON.stringify({ url: 5 }));
  expect(createResumeStore().get("x")).toBeUndefined();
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
