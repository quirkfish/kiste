// Reine Regeln der Gast-Links (#216, F-76, ADR 0019): Wahl des Ablaufs, Warnungen zur Adresse, wer widerrufen darf und
// wann Gäste mehr als die Hauptdatei bekommen.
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

test("Ablauf: genau 1, 7, 30 und 90 Tage, vorbelegt der Standard des Servers, nie unbegrenzt", () => {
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
  ["kein Link", []],
])("urlWarnings(%s) = %j", (url, expected) => {
  expect(urlWarnings(url)).toEqual(expected);
});

test("Zustände: jeder hat ein Abzeichen; widerrufen lassen sich nur aktive und ruhende", () => {
  expect(Object.keys(STATE_BADGE).sort()).toEqual([...SHARE_LINK_STATES].sort());
  expect(SHARE_LINK_STATES.filter((state) => revocable({ state }))).toEqual([
    "active",
    "suspended",
  ]);
});

test("mayRevoke: der Ersteller oder wer verwaltet, nur bei aktiven und ruhenden Links", () => {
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

test("sharesExtraFiles: nur bei einer .gltf-Hauptdatei, nicht bei .glb, Bildern oder einer Extra-Datei .gltf", () => {
  const files = (path: string, mime: string, role: "main" | "extra" = "main") =>
    version("a1", 1, { files: [{ path, mime, role, size: 1, sha256: "f".repeat(64) }] });
  expect(sharesExtraFiles(files("ship.gltf", "model/gltf+json"))).toBe(true);
  expect(sharesExtraFiles(files("ship", "model/gltf+json"))).toBe(true);
  expect(sharesExtraFiles(files("ship.glb", "model/gltf-binary"))).toBe(false);
  expect(sharesExtraFiles(files("hull.png", "image/png"))).toBe(false);
  expect(sharesExtraFiles(files("ship.gltf", "model/gltf+json", "extra"))).toBe(false);
  expect(sharesExtraFiles(undefined)).toBe(false);
});

test("guestLinkBody: alle vier Felder, das Etikett getrimmt", () => {
  expect(
    guestLinkBody({ assetId: "a1", version: 2, expiresInDays: 30, label: "  Für Kunde X " }),
  ).toEqual({ assetId: "a1", version: 2, expiresInDays: 30, label: "Für Kunde X" });
});
