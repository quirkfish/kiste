// CHANGELOG.md from Conventional Commits (docs/releasing.md).
//
//   node scripts/changelog.ts draft <version> [--since <ref>]   draft section from `git log <ref>..HEAD`; <ref> defaults
//                                                               to the latest `v*` tag. Edit it, then put it on top of
//                                                               CHANGELOG.md.
//   node scripts/changelog.ts notes <version>                   the section of <version> from CHANGELOG.md, as release
//                                                               notes (release workflow); fails if it is missing or
//                                                               still marked unreleased.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

export type Commit = { subject: string; body: string };

const HEADER = /^(?<type>[a-z]+)(?:\((?<scope>[^)]*)\))?(?<bang>!)?: (?<description>.+)$/;

/** The sections of a draft, in order; commit types not listed here (docs, test, ci, chore, …) are left out. */
const GROUPS: [type: string, heading: string][] = [
  ["feat", "Features"],
  ["fix", "Fixes"],
  ["perf", "Performance"],
];

/** One bullet: `**scope:** description (#N)`; the pull request number stays as GitHub links it. */
function bullet(scope: string | undefined, description: string) {
  return `- ${scope ? `**${scope}:** ` : ""}${description}`;
}

/**
 * A draft section for `version` from commits (newest first, as `git log` lists them). A breaking change (`feat!:` or a
 * `BREAKING CHANGE:` line in the body) is listed only under "Breaking changes".
 */
export function draftSection(version: string, date: string, commits: Commit[]): string {
  const breaking: string[] = [];
  const groups = new Map<string, string[]>(GROUPS.map(([type]) => [type, []]));
  for (const { subject, body } of commits) {
    const m = HEADER.exec(subject.trim())?.groups;
    if (!m?.type || !m.description) continue;
    const note = /^BREAKING[ -]CHANGE: (.+)$/m.exec(body)?.[1];
    if (m.bang || note)
      breaking.push(bullet(m.scope, note ? `${m.description}: ${note}` : m.description));
    else groups.get(m.type)?.push(bullet(m.scope, m.description));
  }
  const parts = [`## [${version}] - ${date}`];
  if (breaking.length > 0) parts.push(`### Breaking changes\n\n${breaking.join("\n")}`);
  for (const [type, heading] of GROUPS) {
    const lines = groups.get(type) ?? [];
    if (lines.length > 0) parts.push(`### ${heading}\n\n${lines.join("\n")}`);
  }
  return `${parts.join("\n\n")}\n`;
}

/** The body of the `## [version]` section of a changelog, without its heading. */
export function releaseNotes(changelog: string, version: string): string {
  const lines = changelog.split(/\r?\n/);
  const start = lines.findIndex((l) => l.startsWith(`## [${version}]`));
  if (start < 0) throw new Error(`CHANGELOG.md has no section "## [${version}]"`);
  if (/unreleased/i.test(lines[start] ?? "")) {
    throw new Error(
      `CHANGELOG.md still marks ${version} as unreleased; set the release date first`,
    );
  }
  const end = lines.findIndex((l, i) => i > start && l.startsWith("## "));
  return `${lines
    .slice(start + 1, end < 0 ? undefined : end)
    .join("\n")
    .trim()}\n`;
}

const git = (...args: string[]) =>
  execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });

function commitsSince(ref: string | undefined): Commit[] {
  const range = ref ? [`${ref}..HEAD`] : ["HEAD"];
  return git("log", "--format=%s%x1f%b%x1e", ...range)
    .split("\x1e")
    .map((record) => record.trim())
    .filter(Boolean)
    .map((record) => {
      const [subject = "", body = ""] = record.split("\x1f");
      return { subject, body };
    });
}

function latestTag(): string | undefined {
  try {
    return git("describe", "--tags", "--abbrev=0", "--match", "v*").trim();
  } catch {
    return undefined; // no tag yet: the whole history
  }
}

if (import.meta.main) {
  const [command, version, ...rest] = process.argv.slice(2);
  if (!version || !/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(version)) {
    throw new Error("usage: node scripts/changelog.ts draft|notes <version> [--since <ref>]");
  }
  if (command === "notes") {
    process.stdout.write(releaseNotes(readFileSync("CHANGELOG.md", "utf8"), version));
  } else if (command === "draft") {
    const since = rest[0] === "--since" ? rest[1] : latestTag();
    const today = new Date().toISOString().slice(0, 10);
    process.stdout.write(draftSection(version, today, commitsSince(since)));
  } else {
    throw new Error(`unknown command "${command}"; use draft or notes`);
  }
}
