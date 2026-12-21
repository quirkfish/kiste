import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { draftSection, releaseNotes } from "./changelog.ts";

test("a draft groups features and fixes, lists breaking changes first and leaves out the rest", () => {
  expect(
    draftSection("1.2.0", "2027-01-31", [
      { subject: "fix(cli): keep the order (#12)", body: "" },
      { subject: "docs: explain the pass", body: "" },
      { subject: "feat(server)!: drop the v0 routes (#11)", body: "" },
      {
        subject: "feat: search by colour",
        body: "BREAKING CHANGE: the colour filter is a list now",
      },
      { subject: "ci: cache the store", body: "" },
      { subject: "not a conventional commit", body: "" },
    ]),
  ).toBe(
    [
      "## [1.2.0] - 2027-01-31",
      "",
      "### Breaking changes",
      "",
      "- **server:** drop the v0 routes (#11)",
      "- search by colour: the colour filter is a list now",
      "",
      "### Fixes",
      "",
      "- **cli:** keep the order (#12)",
      "",
    ].join("\n"),
  );
});

const changelog = `# Changelog

## [1.1.0] - unreleased

- next

## [1.0.0] - 2027-01-01

### Fixes

- one

## [0.9.0] - 2026-12-01

- old
`;

test("release notes are the body of the version's section", () => {
  expect(releaseNotes(changelog, "1.0.0")).toBe("### Fixes\n\n- one\n");
  expect(releaseNotes(changelog, "0.9.0")).toBe("- old\n");
});

test("release notes fail for a missing or unreleased version", () => {
  expect(() => releaseNotes(changelog, "2.0.0")).toThrow('no section "## [2.0.0]"');
  expect(() => releaseNotes(changelog, "1.1.0")).toThrow("unreleased");
});

test("CHANGELOG.md has a section for the version in package.json", () => {
  const { version } = JSON.parse(
    readFileSync(new URL("../package.json", import.meta.url), "utf8"),
  ) as { version: string };
  expect(readFileSync(new URL("../CHANGELOG.md", import.meta.url), "utf8")).toContain(
    `## [${version}]`,
  );
});
