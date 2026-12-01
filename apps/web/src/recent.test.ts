import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { RECENT_MAX, readRecent, rememberAsset } from "./lib/recent";

const KEY = "kiste.user.u1.recent";
const read = () => readRecent("u1");
const remember = (entry: Parameters<typeof rememberAsset>[1]) => rememberAsset("u1", entry);
const asset = (n: number, fields: Partial<Parameters<typeof rememberAsset>[1]> = {}) => ({
  projectSlug: "moonbase",
  slug: `asset-${n}`,
  name: `Asset ${n}`,
  type: "image" as const,
  ...fields,
});

beforeEach(() => localStorage.clear());
afterEach(() => vi.restoreAllMocks());

test("recently viewed: the newest comes first, one opened again moves to the front and appears only once", () => {
  expect(read()).toEqual([]);
  remember(asset(1));
  remember(asset(2));
  remember(asset(1, { name: "Asset 1 new" }));
  expect(read().map((r) => [r.slug, r.name])).toEqual([
    ["asset-1", "Asset 1 new"],
    ["asset-2", "Asset 2"],
  ]);
});

test("recently viewed: separate per user; the old key without a user is deleted and not carried over", () => {
  localStorage.setItem(
    "kiste.recent",
    JSON.stringify([{ project: "secret", slug: "plan", name: "Plan", type: "image" }]),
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

  // Writing removes the old key as well.
  localStorage.setItem("kiste.recent", "[]");
  rememberAsset("u1", asset(3));
  expect(localStorage.getItem("kiste.recent")).toBeNull();
});

test("recently viewed: at most 12; the oldest drops out first", () => {
  for (let n = 1; n <= RECENT_MAX + 3; n++) remember(asset(n));
  const slugs = read().map((r) => r.slug);
  expect(slugs).toHaveLength(12);
  expect(slugs[0]).toBe("asset-15");
  expect(slugs.at(-1)).toBe("asset-4");
});

test("recently viewed: the asset page knows no thumbnail, one remembered earlier stays", () => {
  const sha = "a".repeat(64);
  remember(asset(1, { thumbnailSha256: sha }));
  remember(asset(1)); // the asset page
  expect(read()[0]?.thumbnailSha256).toBe(sha);
  // A newer thumbnail replaces it; `null` (none yet) leaves it in place.
  remember(asset(1, { thumbnailSha256: "b".repeat(64) }));
  expect(read()[0]?.thumbnailSha256).toBe("b".repeat(64));
  remember(asset(1, { thumbnailSha256: null }));
  expect(read()[0]?.thumbnailSha256).toBe("b".repeat(64));
});

test("recently viewed: broken entries in storage break nothing and are dropped", () => {
  localStorage.setItem(KEY, "not json");
  expect(read()).toEqual([]);
  localStorage.setItem(KEY, JSON.stringify({ not: "a list" }));
  expect(read()).toEqual([]);
  localStorage.setItem(
    KEY,
    JSON.stringify([
      { project: "p", slug: "ok", name: "Ok", type: "image" },
      { project: "p", slug: "no-type", name: "No type", type: "bogus" },
      { project: 3, slug: "number", name: "Number", type: "image" },
      { project: "p", slug: "sha", name: "Sha", type: "text", thumbnailSha256: "<script>" },
      null,
    ]),
  );
  expect(read().map((r) => [r.slug, r.thumbnailSha256])).toEqual([
    ["ok", undefined],
    ["sha", undefined],
  ]);
  // Writing over broken data replaces it.
  remember(asset(1));
  expect(read().map((r) => r.slug)).toEqual(["asset-1", "ok", "sha"]);
});

test("recently viewed: without storage (private window, blocked) it does nothing and does not throw", () => {
  vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
    throw new DOMException("blocked", "SecurityError");
  });
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new DOMException("full", "QuotaExceededError");
  });
  expect(read()).toEqual([]);
  expect(() => remember(asset(1))).not.toThrow();
});
