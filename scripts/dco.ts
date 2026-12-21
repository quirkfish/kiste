// Developer Certificate of Origin check for pull requests (workflow `dco.yml`, CONTRIBUTING.md): every commit of the pull
// request carries a `Signed-off-by:` line with the name and e-mail of its author.
//
// Run by the workflow: `GH_TOKEN=… REPO=owner/name PR=123 node scripts/dco.ts`. It reads the pull request's commits
// through the REST API and runs no code from the pull request.

/** A commit as the REST API lists it for a pull request (only the fields used here). */
export type PullCommit = {
  sha: string;
  commit: { author: { name: string; email: string } | null; message: string };
  parents: { sha: string }[];
};

const SIGN_OFF = /^Signed-off-by:\s*(.+?)\s*<([^<>\s]+)>\s*$/gim;

/** The sign-offs of a commit message as `{name, email}`, in order. */
export function signOffs(message: string): { name: string; email: string }[] {
  return [...message.matchAll(SIGN_OFF)].map((m) => ({ name: m[1] ?? "", email: m[2] ?? "" }));
}

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/**
 * One line per commit without a sign-off of its author; empty if all are fine. Merge commits (more than one parent) are
 * skipped: they bring in commits that are checked themselves, or that are already on the base branch.
 */
export function dcoProblems(commits: PullCommit[]): string[] {
  const problems: string[] = [];
  for (const { sha, commit, parents } of commits) {
    if (parents.length > 1) continue;
    const subject = commit.message.split("\n", 1)[0] ?? "";
    const author = commit.author;
    const short = `${sha.slice(0, 7)} ${subject}`;
    if (!author) {
      problems.push(`${short}: the commit has no author`);
      continue;
    }
    const lines = signOffs(commit.message);
    if (lines.some((s) => same(s.email, author.email) && same(s.name, author.name))) continue;
    problems.push(
      lines.length === 0
        ? `${short}: no "Signed-off-by:" line`
        : `${short}: no "Signed-off-by: ${author.name} <${author.email}>" (the commit's author); found ${lines
            .map((s) => `"${s.name} <${s.email}>"`)
            .join(", ")}`,
    );
  }
  return problems;
}

/** All commits of a pull request; the API lists at most 250, more than that fails the check instead of passing it. */
async function pullCommits(repo: string, pr: string, token: string): Promise<PullCommit[]> {
  const commits: PullCommit[] = [];
  for (let page = 1; ; page++) {
    const res = await fetch(
      `https://api.github.com/repos/${repo}/pulls/${pr}/commits?per_page=100&page=${page}`,
      {
        headers: { authorization: `Bearer ${token}`, accept: "application/vnd.github+json" },
        signal: AbortSignal.timeout(30_000),
      },
    );
    if (!res.ok)
      throw new Error(`Cannot list the commits of #${pr}: ${res.status} ${await res.text()}`);
    const batch = (await res.json()) as PullCommit[];
    commits.push(...batch);
    if (batch.length < 100) {
      if (commits.length >= 250)
        throw new Error(`#${pr} has 250 or more commits; check it by hand`);
      return commits;
    }
  }
}

if (import.meta.main) {
  const { GH_TOKEN, REPO, PR } = process.env;
  if (!GH_TOKEN || !REPO || !PR) throw new Error("GH_TOKEN, REPO and PR must be set");
  const commits = await pullCommits(REPO, PR, GH_TOKEN);
  const problems = dcoProblems(commits);
  if (problems.length > 0) {
    console.error(
      [
        "Every commit needs a sign-off by its author (Developer Certificate of Origin, see CONTRIBUTING.md):",
        ...problems.map((p) => `  ${p}`),
        "",
        "Add it with `git commit --amend --signoff` (last commit) or `git rebase --signoff <base>` (all), then force-push.",
      ].join("\n"),
    );
    process.exit(1);
  }
  console.log(`DCO: all ${commits.length} commits are signed off by their authors.`);
}
