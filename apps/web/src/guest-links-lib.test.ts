// Pure rules of guest links (F-76, ADR 0019): choice of expiry, warnings about the address, who may revoke and
// when guests get more than the main file.
import { SHARE_LINK_DEFAULT_DAYS, SHARE_LINK_MAX_DAYS, SHARE_LINK_STATES } from "@kiste/core";
import { expect, test } from "vitest";
import {
  GUEST_LINK_DAYS,
  GUEST_LINK_DEFAULT_DAYS,
  guestLinkBody,
  mayRevoke,
  revocable,
  STATE_BADGE,
  sharesExtraFiles,
  urlWarnings,
} from "./lib/guest-links";
import { shareLink } from "./test-guest-links";
import { version } from "./test-utils";

test("expiry: exactly 1, 7, 30 and 90 days, preset to the server default, never unlimited", () => {
  expect(GUEST_LINK_DAYS).toEqual([1, 7, 30, 90]);
  expect(GUEST_LINK_DEFAULT_DAYS).toBe(SHARE_LINK_DEFAULT_DAYS);
  expect(GUEST_LINK_DAYS).toContain(GUEST_LINK_DEFAULT_DAYS);
  for (const days of GUEST_LINK_DAYS) {
    expect(Number.isInteger(days) && days >= 1 && days <= SHARE_LINK_MAX_DAYS).toBe(true);
  }
});

test.each([
  ["https://kiste.example.org", []],
  ["https://kiste.example.org/s/abc", []],
  ["https://kiste.example.org:8443/s/abc", []],
  ["http://kiste.example.org/s/abc", ["insecure"]],
  ["http://192.168.1.20:3000/s/abc", ["insecure"]],
  ["http://localhost:3000/s/abc", ["localhost", "insecure"]],
  ["http://localhost", ["localhost", "insecure"]],
  ["https://localhost/s/abc", ["localhost"]],
  ["http://127.0.0.1:3000/s/abc", ["localhost", "insecure"]],
  ["https://127.0.0.1/s/abc", ["localhost"]],
  ["http://[::1]:3000/s/abc", ["localhost", "insecure"]],
  ["https://[::1]/s/abc", ["localhost"]],
  ["https://kiste.localhost/s/abc", ["localhost"]],
  ["https://LOCALHOST/s/abc", ["localhost"]],
  ["https://localhost.example.org/s/abc", []],
  ["not a link", []],
])("urlWarnings(%s) = %j", (url, expected) => {
  expect(urlWarnings(url)).toEqual(expected);
});

test("states: each has a badge; only active and suspended ones can be revoked", () => {
  expect(Object.keys(STATE_BADGE).sort()).toEqual([...SHARE_LINK_STATES].sort());
  expect(SHARE_LINK_STATES.filter((state) => revocable({ state }))).toEqual([
    "active",
    "suspended",
  ]);
});

test("mayRevoke: the creator or a manager, only for active and suspended links", () => {
  const anna = { id: "u-anna" };
  const ben = { id: "u-ben" };
  const own = shareLink("sl1", {
    createdBy: { ...anna, handle: "anna", name: "Anna", kind: "human" },
  });
  expect(mayRevoke(own, anna, false)).toBe(true);
  expect(mayRevoke(own, ben, false)).toBe(false);
  expect(mayRevoke(own, ben, true)).toBe(true);
  expect(mayRevoke(own, null, false)).toBe(false);
  expect(mayRevoke({ ...own, state: "suspended" }, anna, false)).toBe(true);
  for (const state of ["revoked", "expired"] as const) {
    expect(mayRevoke({ ...own, state }, anna, true)).toBe(false);
  }
});

test("sharesExtraFiles: only for a .gltf main file, not for .glb, images or an extra .gltf file", () => {
  const files = (path: string, mime: string, role: "main" | "extra" = "main") =>
    version("a1", 1, { files: [{ path, mime, role, size: 1, sha256: "f".repeat(64) }] });
  expect(sharesExtraFiles(files("ship.gltf", "model/gltf+json"))).toBe(true);
  expect(sharesExtraFiles(files("ship", "model/gltf+json"))).toBe(true);
  expect(sharesExtraFiles(files("ship.glb", "model/gltf-binary"))).toBe(false);
  expect(sharesExtraFiles(files("hull.png", "image/png"))).toBe(false);
  expect(sharesExtraFiles(files("ship.gltf", "model/gltf+json", "extra"))).toBe(false);
  expect(sharesExtraFiles(undefined)).toBe(false);
});

test("guestLinkBody: all four fields, the label trimmed", () => {
  expect(
    guestLinkBody({ assetId: "a1", version: 2, expiresInDays: 30, label: "  For client X " }),
  ).toEqual({ assetId: "a1", version: 2, expiresInDays: 30, label: "For client X" });
});
