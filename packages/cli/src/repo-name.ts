// The name of a repository for `kiste init` (ADR 0026, addendum): it comes from the repository, not from the directory,
// so that every checkout and every worktree of the same repository reports under the same name. Asks `git`, which is
// present in a repository anyway; without Git (or outside a repository) it falls back to the directory name.
import { execFile } from "node:child_process";
import { basename, dirname, resolve } from "node:path";

/** Where the name comes from: the `origin` URL, the directory of the main worktree or the current directory. */
export type RepoNameSource = "origin" | "repository" | "directory";

/** One line of `git` output in `dir`, or `undefined` (no repository, no value, no Git). */
function git(dir: string, args: string[]): Promise<string | undefined> {
  // Only the directory determines the repository: variables of a surrounding Git call (e.g. in a hook) do not count.
  const {
    GIT_DIR: _d,
    GIT_WORK_TREE: _w,
    GIT_COMMON_DIR: _c,
    GIT_INDEX_FILE: _i,
    ...env
  } = process.env;
  return new Promise((done) => {
    execFile("git", args, { cwd: dir, env, timeout: 10_000 }, (err, stdout) => {
      const value = err ? "" : String(stdout).trim();
      done(value === "" ? undefined : value);
    });
  });
}

/** The last part of a URL without `.git`: `git@github.com:me/sketchbook.git` and `https://…/sketchbook/` give `sketchbook`. */
export function nameFromRemote(url: string): string | undefined {
  const last =
    url
      .trim()
      .replace(/[/\\]+$/, "")
      .split(/[/\\:]/)
      .at(-1) ?? "";
  // A part with `@` is the `user:password@host` of a URL without a path, not a repository: a password or token must
  // never become the name (it is written to `kiste.json` and sent to the server).
  const name = last.includes("@") ? "" : last.replace(/\.git$/i, "");
  return name === "" ? undefined : name;
}

/**
 * The name of the repository `dir` is in, not yet in the form of the ADR: from the `origin` URL, otherwise from the
 * directory of the main worktree (`git rev-parse --git-common-dir`; in a worktree it would otherwise be named like the
 * worktree), otherwise the name of `dir`.
 */
export async function repoName(dir: string): Promise<{ name: string; source: RepoNameSource }> {
  const url = await git(dir, ["config", "--get", "remote.origin.url"]);
  const fromUrl = url === undefined ? undefined : nameFromRemote(url);
  if (fromUrl) return { name: fromUrl, source: "origin" };
  const common = await git(dir, ["rev-parse", "--git-common-dir"]);
  if (common) {
    const absolute = resolve(dir, common);
    // `…/sketchbook/.git` normally; a repository without a working tree is named `sketchbook.git`.
    const main =
      basename(absolute) === ".git"
        ? basename(dirname(absolute))
        : basename(absolute).replace(/\.git$/i, "");
    if (main) return { name: main, source: "repository" };
  }
  return { name: basename(dir), source: "directory" };
}
