// Pure rules of member management (`lib/members.ts`) and the texts for the error codes of the members API.
import { KisteApiError } from "@quirkfish/kiste-api";
import i18n from "i18next";
import { expect, test } from "vitest";
import { errorText } from "@/lib/errors";
import { isLastAdmin, leavesPage, memberCandidates, sortMembers } from "@/lib/members";
import { human, member } from "./test-members";
import "./i18n";

const ANNA = human("anna");
const BEN = human("ben");
const CARL = human("carl");
const DORA = human("dora");

test("sortMembers: by role descending, then by name", () => {
  const sorted = sortMembers([
    member(BEN, "viewer"),
    member(DORA, "project_admin"),
    member(CARL, "editor"),
    member(ANNA, "viewer"),
    member(human("eva", { name: "Anna" }), "commenter"),
    member(BEN, "project_admin"),
  ]);
  expect(sorted.map((m) => `${m.role} ${m.user.handle}`)).toEqual([
    "project_admin ben",
    "project_admin dora",
    "editor carl",
    "commenter eva",
    "viewer anna",
    "viewer ben",
  ]);
});

test("isLastAdmin: only the sole active project admin; deactivated ones do not count", () => {
  const one = [member(ANNA, "project_admin"), member(BEN, "editor")];
  expect(isLastAdmin(one, ANNA.id)).toBe(true);
  expect(isLastAdmin(one, BEN.id)).toBe(false);

  const two = [member(ANNA, "project_admin"), member(BEN, "project_admin")];
  expect(isLastAdmin(two, ANNA.id)).toBe(false);

  // The second admin is deactivated: Anna stays the last one, the deactivated one never is.
  const disabled = [
    member(ANNA, "project_admin"),
    member(BEN, "project_admin", { disabledAt: "2026-01-02T00:00:00.000Z" }),
  ];
  expect(isLastAdmin(disabled, ANNA.id)).toBe(true);
  expect(isLastAdmin(disabled, BEN.id)).toBe(false);

  // Without an active project admin nobody is "the last one".
  expect(isLastAdmin([member(ANNA, "editor")], ANNA.id)).toBe(false);
});

test("memberCandidates: only humans who are not members yet", () => {
  const bot = { id: "agent-comfy", handle: "comfy", name: "Comfy", kind: "agent" };
  const users = [ANNA, BEN, bot, CARL];
  expect(memberCandidates(users, [member(BEN, "viewer")]).map((u) => u.handle)).toEqual([
    "anna",
    "carl",
  ]);
  expect(memberCandidates([bot], [])).toEqual([]);
});

test("leavesPage: demoting yourself below project admin and removing yourself, except for global admins", () => {
  const me = { id: ANNA.id, isAdmin: false };
  const own = member(ANNA, "project_admin");
  expect(leavesPage(me, own, "editor")).toBe(true);
  expect(leavesPage(me, own, "viewer")).toBe(true);
  expect(leavesPage(me, own, null)).toBe(true);
  expect(leavesPage(me, own, "project_admin")).toBe(false);
  // Never for other people's rows.
  expect(leavesPage(me, member(BEN, "project_admin"), "viewer")).toBe(false);
  expect(leavesPage(me, member(BEN, "editor"), null)).toBe(false);
  // Global admins keep the page.
  expect(leavesPage({ ...me, isAdmin: true }, own, "viewer")).toBe(false);
  expect(leavesPage({ ...me, isAdmin: true }, own, null)).toBe(false);
});

test("error codes of the members API have German and English texts, not “Unknown error”", () => {
  const [en, de] = [i18n.getFixedT("en"), i18n.getFixedT("de")];
  const api = (status: number, code: string) =>
    new KisteApiError(status, { error: { code, message: code } });

  expect(errorText(en, api(409, "last_project_admin"), "members")).toBe(
    "A project needs at least one project admin. Make someone else one first.",
  );
  // German text from de.json.
  expect(errorText(de, api(409, "last_project_admin"), "members")).toBe(
    "Ein Projekt braucht mindestens einen Projekt-Admin. Mache zuerst jemand anderen dazu.",
  );
  for (const [status, code] of [
    [409, "already_member"],
    [404, "not_found"],
    [422, "invalid"],
    [403, "insufficient_role"],
  ] as const) {
    for (const t of [en, de]) {
      const text = errorText(t, api(status, code), "members");
      expect(text, code).not.toBe(t("errors.unknown"));
      expect(text, code).not.toBe(code);
    }
  }
  // An unknown code falls back to "Unknown error".
  expect(errorText(en, api(500, "something_new"), "members")).toBe("Unknown error");
});
