import { HANDLE_MAX_LENGTH, HANDLE_PATTERN, TOKEN_NAME_MAX_LENGTH } from "@kiste/core";
import type { ProjectRole } from "@quirkfish/kiste-api";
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

test('expiry: 30, 90 and 365 days from now, "never" is no expiry', () => {
  expect(expiryDate("30", NOW)).toBe("2026-07-15T12:00:00.000Z");
  expect(expiryDate("90", NOW)).toBe("2026-09-13T12:00:00.000Z");
  expect(expiryDate("365", NOW)).toBe("2027-06-15T12:00:00.000Z");
  expect(expiryDate("never", NOW)).toBeNull();
});

test("defaults: read, write and comment, never verdict; name with the local date, cut to the maximum length", () => {
  expect(DEFAULT_SCOPES).toEqual(["read", "write", "comment"]);
  const day = new Date(2026, 9, 20, 23, 59);
  expect(defaultTokenName("ComfyUI", day)).toBe("ComfyUI 2026-10-20");
  expect(defaultTokenName("  Command line ", new Date(2026, 0, 5))).toBe("Command line 2026-01-05");
  const long = defaultTokenName(`${"a".repeat(88)} ${"b".repeat(100)}`, day);
  expect(long.length).toBeLessThanOrEqual(TOKEN_NAME_MAX_LENGTH);
  expect(long).toBe(`${"a".repeat(88)} 2026-10-20`);
  expect(defaultTokenName("", day)).toBe("2026-10-20");
});

test("state: revoked wins over expired, the expiry instant itself already counts as expired", () => {
  const at = (offset: number) => new Date(NOW + offset).toISOString();
  expect(tokenState({ revokedAt: null, expiresAt: null }, NOW)).toBe("active");
  expect(tokenState({ revokedAt: null, expiresAt: at(DAY) }, NOW)).toBe("active");
  expect(tokenState({ revokedAt: null, expiresAt: at(0) }, NOW)).toBe("expired");
  expect(tokenState({ revokedAt: null, expiresAt: at(-DAY) }, NOW)).toBe("expired");
  expect(tokenState({ revokedAt: at(-1), expiresAt: at(-DAY) }, NOW)).toBe("revoked");
  expect(tokenState({ revokedAt: at(-1), expiresAt: null }, NOW)).toBe("revoked");
});

test("snippets: login, environment variables and MCP with address and token", () => {
  const token = `kiste_${"Ab-_9".repeat(8)}xyz`;
  expect(tokenSnippets("https://kiste.example", token)).toEqual({
    login: "kiste login https://kiste.example",
    env: `KISTE_SERVER=https://kiste.example KISTE_TOKEN=${token}`,
    mcp: `claude mcp add --transport http kiste https://kiste.example/mcp --header "Authorization: Bearer ${token}"`,
  });
});

test("project names: known ones by name, unknown ones (list not loaded yet) by ID", () => {
  const projects = [project("moon", { name: "Moon Base" })];
  expect(projectNames(["id-moon", "id-other"], projects)).toEqual(["Moon Base", "id-other"]);
  expect(projectNames(["id-moon"], undefined)).toEqual(["id-moon"]);
  expect(projectNames([], projects)).toEqual([]);
});

test("handle suggestion follows the name and always matches the pattern and the maximum length", () => {
  expect(suggestHandle("Comfy Bot")).toBe("comfy-bot");
  // German umlauts as input: they are transliterated.
  expect(suggestHandle("  Müller & Söhne  ")).toBe("mueller-soehne");
  expect(suggestHandle("")).toBe("");
  expect(suggestHandle("   ")).toBe("");
  // Nothing sensible to suggest: empty, the person chooses. A name that is too long is cut, without a trailing hyphen.
  expect(suggestHandle("!!!")).toBe("");
  expect(suggestHandle("Item")).toBe("item");
  expect(suggestHandle("Admin")).toBe(""); // reserved, the server would refuse it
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

test("allowedScopes: what the roles in the selection allow (by hand per role); global admins all; empty nothing", () => {
  const as = (role: ProjectRole) => project(`p-${role}`, { role });
  const all = ["read", "write", "comment", "verdict"];
  expect(allowedScopes([as("viewer")], false)).toEqual(["read"]);
  expect(allowedScopes([as("commenter")], false)).toEqual(["read", "comment"]);
  // `verdict` needs the same role as `write` (issue #35).
  expect(allowedScopes([as("editor")], false)).toEqual(all);
  expect(allowedScopes([as("project_admin")], false)).toEqual(all);
  // Mixed: a scope applies as soon as one project in the selection allows it.
  expect(allowedScopes([as("viewer"), as("commenter")], false)).toEqual(["read", "comment"]);
  expect(allowedScopes([as("viewer"), as("editor")], false)).toEqual(all);
  expect(allowedScopes([as("viewer")], true)).toEqual(all);
  expect(allowedScopes([], true)).toEqual(all);
  expect(allowedScopes([], false)).toEqual([]);
});
