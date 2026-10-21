// Reine Regeln der Mitgliederverwaltung (#193, `lib/members.ts`) und die Texte zu den Fehlercodes der Mitglieder-API (#186).
import { KisteApiError } from "@kiste/api";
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

test("sortMembers: nach Rolle absteigend, dann nach Name", () => {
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

test("isLastAdmin: nur der einzige aktive Projekt-Admin; Deaktivierte zählen nicht", () => {
  const one = [member(ANNA, "project_admin"), member(BEN, "editor")];
  expect(isLastAdmin(one, ANNA.id)).toBe(true);
  expect(isLastAdmin(one, BEN.id)).toBe(false);

  const two = [member(ANNA, "project_admin"), member(BEN, "project_admin")];
  expect(isLastAdmin(two, ANNA.id)).toBe(false);

  // Der zweite Admin ist deaktiviert: Anna bleibt die letzte, der Deaktivierte nie.
  const disabled = [
    member(ANNA, "project_admin"),
    member(BEN, "project_admin", { disabledAt: "2026-01-02T00:00:00.000Z" }),
  ];
  expect(isLastAdmin(disabled, ANNA.id)).toBe(true);
  expect(isLastAdmin(disabled, BEN.id)).toBe(false);

  // Ohne aktiven Projekt-Admin ist niemand „der letzte“.
  expect(isLastAdmin([member(ANNA, "editor")], ANNA.id)).toBe(false);
});

test("memberCandidates: nur Menschen, die noch nicht Mitglied sind", () => {
  const bot = { id: "agent-comfy", handle: "comfy", name: "Comfy", kind: "agent" };
  const users = [ANNA, BEN, bot, CARL];
  expect(memberCandidates(users, [member(BEN, "viewer")]).map((u) => u.handle)).toEqual([
    "anna",
    "carl",
  ]);
  expect(memberCandidates([bot], [])).toEqual([]);
});

test("leavesPage: die eigene Herabstufung unter Projekt-Admin und das eigene Entfernen, außer für globale Admins", () => {
  const me = { id: ANNA.id, isAdmin: false };
  const own = member(ANNA, "project_admin");
  expect(leavesPage(me, own, "editor")).toBe(true);
  expect(leavesPage(me, own, "viewer")).toBe(true);
  expect(leavesPage(me, own, null)).toBe(true);
  expect(leavesPage(me, own, "project_admin")).toBe(false);
  // Fremde Zeilen nie.
  expect(leavesPage(me, member(BEN, "project_admin"), "viewer")).toBe(false);
  expect(leavesPage(me, member(BEN, "editor"), null)).toBe(false);
  // Globale Admins behalten die Seite.
  expect(leavesPage({ ...me, isAdmin: true }, own, "viewer")).toBe(false);
  expect(leavesPage({ ...me, isAdmin: true }, own, null)).toBe(false);
});

test("Fehlercodes der Mitglieder-API haben deutsche und englische Texte, nicht „Unbekannter Fehler“", () => {
  const [en, de] = [i18n.getFixedT("en"), i18n.getFixedT("de")];
  const api = (status: number, code: string) =>
    new KisteApiError(status, { error: { code, message: code } });

  expect(errorText(en, api(409, "last_project_admin"), "members")).toBe(
    "A project needs at least one project admin. Make someone else one first.",
  );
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
  // Ein unbekannter Code fällt auf „Unbekannter Fehler“.
  expect(errorText(en, api(500, "something_new"), "members")).toBe("Unknown error");
});
