// Der Name eines Repos für `kiste init` (ADR 0026, Nachtrag; #379): Er kommt vom Repository, nicht vom Verzeichnis, damit
// jeder Checkout und jeder Worktree desselben Repos unter demselben Namen meldet. Fragt `git`, das in einem Repo ohnehin da
// ist; ohne Git (oder außerhalb eines Repos) bleibt es beim Namen des Verzeichnisses.
import { execFile } from "node:child_process";
import { basename, dirname, resolve } from "node:path";

/** Woher der Name kommt: die Adresse von `origin`, das Verzeichnis des Haupt-Worktrees oder das aktuelle Verzeichnis. */
export type RepoNameSource = "origin" | "repository" | "directory";

/** Eine Zeile Ausgabe von `git` in `dir`, oder `undefined` (kein Repo, kein Wert, kein Git). */
function git(dir: string, args: string[]): Promise<string | undefined> {
  // Nur das Verzeichnis bestimmt das Repo: Variablen eines umgebenden Git-Aufrufs (etwa in einem Hook) zählen nicht.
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

/** Der letzte Teil einer Adresse ohne `.git`: `git@github.com:me/kritzel.git` und `https://…/kritzel/` ergeben `kritzel`. */
export function nameFromRemote(url: string): string | undefined {
  const last =
    url
      .trim()
      .replace(/[/\\]+$/, "")
      .split(/[/\\:]/)
      .at(-1) ?? "";
  // Ein Teil mit `@` ist `nutzer:passwort@host` einer Adresse ohne Pfad, kein Repository: Ein Passwort oder Token darf
  // nie zum Namen werden (er steht in der `kiste.json` und geht an den Server).
  const name = last.includes("@") ? "" : last.replace(/\.git$/i, "");
  return name === "" ? undefined : name;
}

/**
 * Der Name des Repos, in dem `dir` liegt, noch nicht in der Form des ADR: aus der Adresse von `origin`, sonst aus dem
 * Verzeichnis des Haupt-Worktrees (`git rev-parse --git-common-dir`; in einem Worktree hieße er sonst wie der Worktree),
 * sonst der Name von `dir`.
 */
export async function repoName(dir: string): Promise<{ name: string; source: RepoNameSource }> {
  const url = await git(dir, ["config", "--get", "remote.origin.url"]);
  const fromUrl = url === undefined ? undefined : nameFromRemote(url);
  if (fromUrl) return { name: fromUrl, source: "origin" };
  const common = await git(dir, ["rev-parse", "--git-common-dir"]);
  if (common) {
    const absolute = resolve(dir, common);
    // `…/kritzel/.git` im Normalfall; ein Repo ohne Arbeitsverzeichnis heißt `kritzel.git`.
    const main =
      basename(absolute) === ".git"
        ? basename(dirname(absolute))
        : basename(absolute).replace(/\.git$/i, "");
    if (main) return { name: main, source: "repository" };
  }
  return { name: basename(dir), source: "directory" };
}
