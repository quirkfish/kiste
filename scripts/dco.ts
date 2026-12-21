// Developer Certificate of Origin check for pull requests (workflow `dco.yml`, CONTRIBUTING.md): every commit of the pull
// request carries a `Signed-off-by:` line with the name and e-mail of its author.
//
// Run by the workflow: `GH_TOKEN=… REPO=owner/name PR=123 AUTHOR=login node scripts/dco.ts`. It reads the pull
// request's commits and its author's permission through the REST API and runs no code from the pull request.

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

/**
 * Maintainers are exempt: they hold the copyright and squash-merge every pull request onto main themselves. A maintainer
 * is whoever can write to the repository (`permission` of the collaborator permission API: `admin` or `write`, which
 * includes the maintain role). Not `author_association` of the event: for an organization member with private
 * membership it says CONTRIBUTOR, so the exemption did not apply to the maintainers' own pull requests (#57).
 */
export function isMaintainer(permission: string | undefined): boolean {
  return permission === "admin" || permission === "write";
}

const api = (url: string, token: string) =>
  fetch(`https://api.github.com/${url}`, {
    headers: { authorization: `Bearer ${token}`, accept: "application/vnd.github+json" },
    signal: AbortSignal.timeout(30_000),
  });

/** The author's permission on the repository; `none` for someone who is not a collaborator (404). */
async function permissionOf(repo: string, login: string, token: string): Promise<string> {
  const res = await api(
    `repos/${repo}/collaborators/${encodeURIComponent(login)}/permission`,
    token,
  );
  if (res.status === 404) return "none";
  if (!res.ok)
    throw new Error(`Cannot read the permission of ${login}: ${res.status} ${await res.text()}`);
  return ((await res.json()) as { permission?: string }).permission ?? "none";
}

/** All commits of a pull request; the API lists at most 250, more than that fails the check instead of passing it. */
async function pullCommits(repo: string, pr: string, token: string): Promise<PullCommit[]> {
  const commits: PullCommit[] = [];
  for (let page = 1; ; page++) {
    const res = await api(`repos/${repo}/pulls/${pr}/commits?per_page=100&page=${page}`, token);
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

/** The check for one pull request: exit code 0 (passed or exempt) or 1. */
async function check(token: string, repo: string, pr: string, author: string): Promise<number> {
  const permission = await permissionOf(repo, author, token);
  if (isMaintainer(permission)) {
    console.log(
      `DCO: ${author} is a maintainer (${permission} permission); the check does not apply.`,
    );
    return 0;
  }
  const commits = await pullCommits(repo, pr, token);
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
    return 1;
  }
  console.log(`DCO: all ${commits.length} commits are signed off by their authors.`);
  return 0;
}

if (import.meta.main) {
  const { GH_TOKEN, REPO, PR, AUTHOR } = process.env;
  if (!GH_TOKEN || !REPO || !PR || !AUTHOR)
    throw new Error("GH_TOKEN, REPO, PR and AUTHOR must be set");
  process.exitCode = await check(GH_TOKEN, REPO, PR, AUTHOR);
}
