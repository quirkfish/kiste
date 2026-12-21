import { KisteApiError, type ProjectRole, type User } from "@quirkfish/kiste-api";
import i18n from "i18next";
import { expect, test } from "vitest";
import { buildThreads, fixingVersions, mayChange } from "./lib/comments";
import { errorText } from "./lib/errors";
import { comment } from "./test-comments";
import { version } from "./test-utils";
import "./i18n";

const ANNA = { id: "u3", handle: "anna", name: "Anna", kind: "human" } as const;
const ME: User = { id: "u1", handle: "alex", name: "Alex", kind: "human", isAdmin: false };

test("threads: roots in list order, replies at their root, oldest first", () => {
  const list = [
    comment("a", "c1"),
    comment("a", "c2", { parentId: "c1" }),
    comment("a", "c3", { version: 2 }),
    comment("a", "c4", { parentId: "c1" }),
  ];
  expect(buildThreads(list).map((t) => [t.root.id, t.replies.map((r) => r.id)])).toEqual([
    ["c1", ["c2", "c4"]],
    ["c3", []],
  ]);
  expect(buildThreads([])).toEqual([]);
});

// Who may edit and delete (ADR 0016): [own, other's, authorless comment (admin token)] per role in the project.
// Written by hand, not computed from `can`; `undefined` means the role is not known (yet) or missing.
const MAY_CHANGE: [ProjectRole | undefined, [boolean, boolean, boolean]][] = [
  [undefined, [false, false, false]],
  ["viewer", [false, false, false]],
  ["commenter", [true, false, false]],
  ["editor", [true, false, false]],
  ["project_admin", [true, true, true]],
];

test.each(MAY_CHANGE)("edit and delete with role %s", (role, expected) => {
  const own = comment("a", "c1", { author: ME });
  const foreign = comment("a", "c2", { author: ANNA });
  const token = comment("a", "c3", { author: null });
  expect([own, foreign, token].map((c) => mayChange(ME, c, role))).toEqual(expected);
  // Global admins may do everything, with any role and without one.
  expect([own, foreign, token].map((c) => mayChange({ ...ME, isAdmin: true }, c, role))).toEqual([
    true,
    true,
    true,
  ]);
  // Nothing without a signed-in person.
  expect(mayChange(null, own, role)).toBe(false);
  expect(mayChange(undefined, own, role)).toBe(false);
});

test("only a later version can fix a comment, newest first", () => {
  const versions = [1, 2, 3, 4].map((n) => version("a", n));
  expect(fixingVersions(versions, 2).map((v) => v.number)).toEqual([4, 3]);
  expect(fixingVersions(versions, 4)).toEqual([]);
  // The caller's list stays as it is.
  expect(versions.map((v) => v.number)).toEqual([1, 2, 3, 4]);
});

test("error texts are in the UI language, comments.errors before errors", () => {
  const [en, de] = [i18n.getFixedT("en"), i18n.getFixedT("de")];
  const api = (status: number, code: string, message: string) =>
    new KisteApiError(status, { error: { code, message } });
  const text = (t: typeof en, error: Error) => errorText(t, error, "comments");

  // The conflict on deletion has its own translated text; neither the server's message nor the
  // general text for `conflict` ("Kiste is already set up") appears.
  const conflict = api(
    409,
    "conflict",
    "The comment has replies from others; only an admin can delete it then",
  );
  expect(text(en, conflict)).toBe(
    "This comment has replies from others; only an admin can delete it.",
  );
  // The German texts come from de.json.
  expect(text(de, conflict)).toBe(
    "Dieser Kommentar hat Antworten anderer; nur ein Admin kann ihn löschen.",
  );
  expect(errorText(en, conflict)).toBe("Kiste is already set up"); // without the area the general text applies

  expect(text(en, api(403, "forbidden", "x"))).toMatch(/only your own comments/);
  expect(text(de, api(403, "forbidden", "x"))).toMatch(/Nur eigene Kommentare/);
  expect(text(en, api(404, "not_found", "x"))).toBe("This comment no longer exists.");
  // A place the server rejects (the kind does not fit the file) has its own text instead of "Unknown error".
  expect(text(en, api(422, "anchor_invalid", "Invalid anchor: x must be between 0 and 1"))).toMatch(
    /place of this comment/,
  );
  expect(text(de, api(422, "anchor_invalid", "x"))).toMatch(/Ort dieses Kommentars/);
  expect(text(en, api(500, "internal_error", "x"))).toBe("Internal server error");
  expect(text(en, api(418, "teapot", "x"))).toBe("Unknown error");
});
