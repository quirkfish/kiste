import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { RECENT_MAX, readRecent, rememberAsset } from "./lib/recent";

const KEY = "kiste.user.u1.recent";
const read = () => readRecent("u1");
const remember = (entry: Parameters<typeof rememberAsset>[1]) => rememberAsset("u1", entry);
const asset = (n: number, fields: Partial<Parameters<typeof rememberAsset>[1]> = {}) => ({
  projectSlug: "space-boys",
  slug: `asset-${n}`,
  name: `Asset ${n}`,
  type: "image" as const,
  ...fields,
});

beforeEach(() => localStorage.clear());
afterEach(() => vi.restoreAllMocks());

test("zuletzt angesehen: das Neueste steht vorn, ein erneut geöffnetes rückt nach vorn und steht nur einmal da", () => {
  expect(read()).toEqual([]);
  remember(asset(1));
  remember(asset(2));
  remember(asset(1, { name: "Asset 1 neu" }));
  expect(read().map((r) => [r.slug, r.name])).toEqual([
    ["asset-1", "Asset 1 neu"],
    ["asset-2", "Asset 2"],
  ]);
});

test("zuletzt angesehen: je Benutzer getrennt; der alte Schlüssel ohne Benutzer wird gelöscht und nicht übernommen", () => {
  localStorage.setItem(
    "kiste.recent",
    JSON.stringify([{ project: "geheim", slug: "plan", name: "Plan", type: "image" }]),
  );
  expect(readRecent("u2")).toEqual([]);
  expect(localStorage.getItem("kiste.recent")).toBeNull();

  rememberAsset("u1", asset(1));
  rememberAsset("u2", asset(2));
  expect(readRecent("u1").map((r) => r.slug)).toEqual(["asset-1"]);
  expect(readRecent("u2").map((r) => r.slug)).toEqual(["asset-2"]);
  expect(readRecent("u3")).toEqual([]);
  expect(Object.keys(localStorage).sort()).toEqual([
    "kiste.user.u1.recent",
    "kiste.user.u2.recent",
  ]);

  // Auch das Schreiben räumt den alten Schlüssel weg.
  localStorage.setItem("kiste.recent", "[]");
  rememberAsset("u1", asset(3));
  expect(localStorage.getItem("kiste.recent")).toBeNull();
});

test("zuletzt angesehen: höchstens 12; das Älteste fällt zuerst heraus", () => {
  for (let n = 1; n <= RECENT_MAX + 3; n++) remember(asset(n));
  const slugs = read().map((r) => r.slug);
  expect(slugs).toHaveLength(12);
  expect(slugs[0]).toBe("asset-15");
  expect(slugs.at(-1)).toBe("asset-4");
});

test("zuletzt angesehen: die Asset-Seite kennt kein Thumbnail, ein früher gemerktes bleibt", () => {
  const sha = "a".repeat(64);
  remember(asset(1, { thumbnailSha256: sha }));
  remember(asset(1)); // die Asset-Seite
  expect(read()[0]?.thumbnailSha256).toBe(sha);
  // Ein Thumbnail mit neuem Stand ersetzt es; `null` (noch keins) lässt es stehen.
  remember(asset(1, { thumbnailSha256: "b".repeat(64) }));
  expect(read()[0]?.thumbnailSha256).toBe("b".repeat(64));
  remember(asset(1, { thumbnailSha256: null }));
  expect(read()[0]?.thumbnailSha256).toBe("b".repeat(64));
});

test("zuletzt angesehen: Kaputtes im Speicher bricht nichts und fällt weg", () => {
  localStorage.setItem(KEY, "kein json");
  expect(read()).toEqual([]);
  localStorage.setItem(KEY, JSON.stringify({ not: "a list" }));
  expect(read()).toEqual([]);
  localStorage.setItem(
    KEY,
    JSON.stringify([
      { project: "p", slug: "ok", name: "Ok", type: "image" },
      { project: "p", slug: "kein-typ", name: "Kein Typ", type: "bogus" },
      { project: 3, slug: "zahl", name: "Zahl", type: "image" },
      { project: "p", slug: "sha", name: "Sha", type: "text", thumbnailSha256: "<script>" },
      null,
    ]),
  );
  expect(read().map((r) => [r.slug, r.thumbnailSha256])).toEqual([
    ["ok", undefined],
    ["sha", undefined],
  ]);
  // Das Schreiben über Kaputtem ersetzt es.
  remember(asset(1));
  expect(read().map((r) => r.slug)).toEqual(["asset-1", "ok", "sha"]);
});

test("zuletzt angesehen: ohne Speicher (privates Fenster, gesperrt) tut es nichts und wirft nicht", () => {
  vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
    throw new DOMException("gesperrt", "SecurityError");
  });
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new DOMException("voll", "QuotaExceededError");
  });
  expect(read()).toEqual([]);
  expect(() => remember(asset(1))).not.toThrow();
});
