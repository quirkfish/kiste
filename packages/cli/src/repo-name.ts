// The name of a repository for `kiste init` (ADR 0026, addendum): it comes from the repository, not from the directory,
// so that every checkout and every worktree of the same repository reports under the same name. Asks `git`, which is
// present in a repository anyway; without Git (or outside a repository) it falls back to the directory name.
import { execFile } from "node:child_process";
import { statSync } from "node:fs";
import { basename, dirname, resolve, win32 } from "node:path";

/** Where the name comes from: the `origin` URL, the directory of the main worktree or the current directory. */
export type RepoNameSource = "origin" | "repository" | "directory";

const isFile = (path: string) => statSync(path, { throwIfNoEntry: false })?.isFile() === true;

/**
 * The program to start as Git. On POSIX the bare name: `execFile` searches only `PATH`. On Windows a bare name is looked
 * up in the child's working directory before `PATH` (unless `NoDefaultCurrentDirectoryInExePath` is set), so a `git.exe`
 * shipped in a cloned repository would run with the user's rights: there it is the absolute path of the first `git.exe`
 * in an absolute `PATH` entry (`.` and relative entries would again point into the repository), or `undefined`.
 */
export function gitProgram(
  platform: NodeJS.Platform,
  env: Record<string, string | undefined>,
  exists: (path: string) => boolean = isFile,
): string | undefined {
  if (platform !== "win32") return "git";
  // Windows names the variable `Path`; a copy of `process.env` is no longer case-insensitive.
  const path = Object.entries(env).find(([key]) => key.toUpperCase() === "PATH")?.[1] ?? "";
  for (const entry of path.split(";")) {
    const dir = entry.trim().replace(/^"(.*)"$/, "$1");
    // Only a drive path counts (`C:\…`), not `\dir`, which is relative to the current drive.
    if (!win32.isAbsolute(dir) || !/^([A-Za-z]:|\\\\)/.test(dir)) continue;
    const program = win32.join(dir, "git.exe");
    if (exists(program)) return program;
  }
  return undefined;
}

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
  const program = gitProgram(process.platform, env);
  if (program === undefined) return Promise.resolve(undefined);
  return new Promise((done) => {
    // `-C` instead of `cwd`: the program is never looked up in the repository, whatever the platform does.
    execFile(program, ["-C", dir, ...args], { env, timeout: 10_000 }, (err, stdout) => {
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
