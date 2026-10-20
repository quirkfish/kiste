import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { RECENT_MAX, readRecent, rememberAsset } from "./lib/recent";

const KEY = "kiste.recent";
const asset = (n: number, fields: Partial<Parameters<typeof rememberAsset>[0]> = {}) => ({
  projectSlug: "space-boys",
  slug: `asset-${n}`,
  name: `Asset ${n}`,
  type: "image" as const,
  ...fields,
});

beforeEach(() => localStorage.clear());
afterEach(() => vi.restoreAllMocks());

test("zuletzt angesehen: das Neueste steht vorn, ein erneut geöffnetes rückt nach vorn und steht nur einmal da", () => {
  expect(readRecent()).toEqual([]);
  rememberAsset(asset(1));
  rememberAsset(asset(2));
  rememberAsset(asset(1, { name: "Asset 1 neu" }));
  expect(readRecent().map((r) => [r.slug, r.name])).toEqual([
    ["asset-1", "Asset 1 neu"],
    ["asset-2", "Asset 2"],
  ]);
});

test("zuletzt angesehen: höchstens 12; das Älteste fällt zuerst heraus", () => {
  for (let n = 1; n <= RECENT_MAX + 3; n++) rememberAsset(asset(n));
  const slugs = readRecent().map((r) => r.slug);
  expect(slugs).toHaveLength(12);
  expect(slugs[0]).toBe("asset-15");
  expect(slugs.at(-1)).toBe("asset-4");
});

test("zuletzt angesehen: die Asset-Seite kennt kein Thumbnail, ein früher gemerktes bleibt", () => {
  const sha = "a".repeat(64);
  rememberAsset(asset(1, { thumbnailSha256: sha }));
  rememberAsset(asset(1)); // die Asset-Seite
  expect(readRecent()[0]?.thumbnailSha256).toBe(sha);
  // Ein Thumbnail mit neuem Stand ersetzt es; `null` (noch keins) lässt es stehen.
  rememberAsset(asset(1, { thumbnailSha256: "b".repeat(64) }));
  expect(readRecent()[0]?.thumbnailSha256).toBe("b".repeat(64));
  rememberAsset(asset(1, { thumbnailSha256: null }));
  expect(readRecent()[0]?.thumbnailSha256).toBe("b".repeat(64));
});

test("zuletzt angesehen: Kaputtes im Speicher bricht nichts und fällt weg", () => {
  localStorage.setItem(KEY, "kein json");
  expect(readRecent()).toEqual([]);
  localStorage.setItem(KEY, JSON.stringify({ not: "a list" }));
  expect(readRecent()).toEqual([]);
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
  expect(readRecent().map((r) => [r.slug, r.thumbnailSha256])).toEqual([
    ["ok", undefined],
    ["sha", undefined],
  ]);
  // Das Schreiben über Kaputtem ersetzt es.
  rememberAsset(asset(1));
  expect(readRecent().map((r) => r.slug)).toEqual(["asset-1", "ok", "sha"]);
});

test("zuletzt angesehen: ohne Speicher (privates Fenster, gesperrt) tut es nichts und wirft nicht", () => {
  vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
    throw new DOMException("gesperrt", "SecurityError");
  });
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new DOMException("voll", "QuotaExceededError");
  });
  expect(readRecent()).toEqual([]);
  expect(() => rememberAsset(asset(1))).not.toThrow();
});
