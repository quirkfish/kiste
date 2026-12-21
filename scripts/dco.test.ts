import { expect, test } from "vitest";
import { dcoProblems, isMaintainer, type PullCommit, signOffs } from "./dco.ts";

const commit = (
  message: string,
  parents = 1,
  author = { name: "Ada Lovelace", email: "ada@example.com" },
) =>
  ({
    sha: "0123456789abcdef",
    commit: { author, message },
    parents: Array.from({ length: parents }, (_, i) => ({ sha: `p${i}` })),
  }) satisfies PullCommit;

test("a sign-off by the author passes, regardless of case and surrounding spaces", () => {
  expect(
    dcoProblems([
      commit("fix(cli): a\n\nSigned-off-by: Ada Lovelace <ada@example.com>"),
      commit(
        "fix(cli): b\n\nCo-authored-by: X <x@example.com>\nsigned-off-by:  ada lovelace  <ADA@example.com> ",
      ),
    ]),
  ).toEqual([]);
});

test("a missing sign-off or one by someone else fails, with the commit named", () => {
  expect(
    dcoProblems([
      commit("feat(web): one"),
      commit("feat(web): two\n\nSigned-off-by: Bob <bob@example.com>"),
      commit("feat(web): three\n\nSigned-off-by: Ada Lovelace <ada@other.example>"),
    ]),
  ).toEqual([
    '0123456 feat(web): one: no "Signed-off-by:" line',
    '0123456 feat(web): two: no "Signed-off-by: Ada Lovelace <ada@example.com>" (the commit\'s author); found "Bob <bob@example.com>"',
    '0123456 feat(web): three: no "Signed-off-by: Ada Lovelace <ada@example.com>" (the commit\'s author); found "Ada Lovelace <ada@other.example>"',
  ]);
});

test("a sign-off only counts on its own line; merge commits are skipped", () => {
  expect(
    dcoProblems([commit("fix: x (Signed-off-by: Ada Lovelace <ada@example.com>)")]),
  ).toHaveLength(1);
  expect(dcoProblems([commit("Merge branch 'main' into feature", 2)])).toEqual([]);
});

test("signOffs lists every sign-off line", () => {
  expect(signOffs("x\n\nSigned-off-by: A <a@x.org>\nSigned-off-by: B C <b@x.org>")).toEqual([
    { name: "A", email: "a@x.org" },
    { name: "B C", email: "b@x.org" },
  ]);
});

test("only authors who can write to the repository count as maintainers", () => {
  expect(isMaintainer("admin")).toBe(true);
  expect(isMaintainer("write")).toBe(true);
  for (const permission of ["read", "none", "", undefined])
    expect(isMaintainer(permission)).toBe(false);
});
