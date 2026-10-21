import type { ProjectRole } from "@kiste/api";
import { HANDLE_MAX_LENGTH, HANDLE_PATTERN, TOKEN_NAME_MAX_LENGTH } from "@kiste/core";
import { expect, test } from "vitest";
import { suggestHandle } from "./lib/agents";
import {
  allowedScopes,
  DEFAULT_SCOPES,
  defaultTokenName,
  expiryDate,
  projectNames,
  tokenSnippets,
  tokenState,
} from "./lib/tokens";
import { project } from "./test-utils";

const NOW = Date.parse("2026-06-15T12:00:00.000Z");
const DAY = 24 * 60 * 60 * 1000;

test("Ablauf: 30, 90 und 365 Tage ab jetzt, „nie“ ist kein Ablauf", () => {
  expect(expiryDate("30", NOW)).toBe("2026-07-15T12:00:00.000Z");
  expect(expiryDate("90", NOW)).toBe("2026-09-13T12:00:00.000Z");
  expect(expiryDate("365", NOW)).toBe("2027-06-15T12:00:00.000Z");
  expect(expiryDate("never", NOW)).toBeNull();
});

test("Vorbelegung: alle drei Scopes; Name mit lokalem Datum, gekürzt auf die Höchstlänge", () => {
  expect(DEFAULT_SCOPES).toEqual(["read", "write", "comment"]);
  const day = new Date(2026, 9, 20, 23, 59);
  expect(defaultTokenName("ComfyUI", day)).toBe("ComfyUI 2026-10-20");
  expect(defaultTokenName("  Kommandozeile ", new Date(2026, 0, 5))).toBe(
    "Kommandozeile 2026-01-05",
  );
  const long = defaultTokenName(`${"a".repeat(88)} ${"b".repeat(100)}`, day);
  expect(long.length).toBeLessThanOrEqual(TOKEN_NAME_MAX_LENGTH);
  expect(long).toBe(`${"a".repeat(88)} 2026-10-20`);
  expect(defaultTokenName("", day)).toBe("2026-10-20");
});

test("Zustand: widerrufen geht vor abgelaufen, die Grenze des Ablaufs gilt schon als abgelaufen", () => {
  const at = (offset: number) => new Date(NOW + offset).toISOString();
  expect(tokenState({ revokedAt: null, expiresAt: null }, NOW)).toBe("active");
  expect(tokenState({ revokedAt: null, expiresAt: at(DAY) }, NOW)).toBe("active");
  expect(tokenState({ revokedAt: null, expiresAt: at(0) }, NOW)).toBe("expired");
  expect(tokenState({ revokedAt: null, expiresAt: at(-DAY) }, NOW)).toBe("expired");
  expect(tokenState({ revokedAt: at(-1), expiresAt: at(-DAY) }, NOW)).toBe("revoked");
  expect(tokenState({ revokedAt: at(-1), expiresAt: null }, NOW)).toBe("revoked");
});

test("Schnipsel: Anmeldung, Umgebungsvariablen und MCP mit Adresse und Token", () => {
  const token = `kiste_${"Ab-_9".repeat(8)}xyz`;
  expect(tokenSnippets("https://kiste.example", token)).toEqual({
    login: "kiste login https://kiste.example",
    env: `KISTE_SERVER=https://kiste.example KISTE_TOKEN=${token}`,
    mcp: `claude mcp add --transport http kiste https://kiste.example/mcp --header "Authorization: Bearer ${token}"`,
  });
});

test("Projektnamen: bekannte mit Namen, unbekannte (Liste noch nicht da) mit ID", () => {
  const projects = [project("moon", { name: "Moon Base" })];
  expect(projectNames(["id-moon", "id-other"], projects)).toEqual(["Moon Base", "id-other"]);
  expect(projectNames(["id-moon"], undefined)).toEqual(["id-moon"]);
  expect(projectNames([], projects)).toEqual([]);
});

test("Handle-Vorschlag folgt dem Namen und erfüllt immer das Muster und die Höchstlänge", () => {
  expect(suggestHandle("Comfy Bot")).toBe("comfy-bot");
  expect(suggestHandle("  Müller & Söhne  ")).toBe("mueller-soehne");
  expect(suggestHandle("")).toBe("");
  expect(suggestHandle("   ")).toBe("");
  // Ohne Buchstaben bleibt „item“ (wie bei Projekten); zu langer Name wird gekürzt, ohne Bindestrich am Ende.
  expect(suggestHandle("!!!")).toBe("item");
  expect(suggestHandle(`${"a".repeat(HANDLE_MAX_LENGTH - 1)} bcdef`)).toBe(
    "a".repeat(HANDLE_MAX_LENGTH - 1),
  );
  for (const name of [
    "Comfy Bot",
    "ÄÖÜ",
    "x".repeat(100),
    "a b c d e f g h i j k l m n o p q r s t",
  ]) {
    const handle = suggestHandle(name);
    expect(HANDLE_PATTERN.test(handle), handle).toBe(true);
    expect(handle.length).toBeLessThanOrEqual(HANDLE_MAX_LENGTH);
  }
});

test("allowedScopes: was die Rolle in der Auswahl zulässt (von Hand je Rolle); globale Admins alle; leer nichts", () => {
  const as = (role: ProjectRole) => project(`p-${role}`, { role });
  expect(allowedScopes([as("viewer")], false)).toEqual(["read"]);
  expect(allowedScopes([as("commenter")], false)).toEqual(["read", "comment"]);
  expect(allowedScopes([as("editor")], false)).toEqual(["read", "write", "comment"]);
  expect(allowedScopes([as("project_admin")], false)).toEqual(["read", "write", "comment"]);
  // Gemischt: Ein Scope gilt, sobald ihn ein Projekt der Auswahl zulässt.
  expect(allowedScopes([as("viewer"), as("commenter")], false)).toEqual(["read", "comment"]);
  expect(allowedScopes([as("viewer"), as("editor")], false)).toEqual(["read", "write", "comment"]);
  expect(allowedScopes([as("viewer")], true)).toEqual(["read", "write", "comment"]);
  expect(allowedScopes([], true)).toEqual(["read", "write", "comment"]);
  expect(allowedScopes([], false)).toEqual([]);
});
