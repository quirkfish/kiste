// Which Git `kiste init` starts (#33): never a `git.exe` from the repository it runs in.
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { gitProgram, repoName } from "./repo-name.ts";
import { tempDir } from "./testing.ts";

describe("gitProgram", () => {
  test("POSIX: the bare name, which execFile looks up only in PATH", () => {
    expect(gitProgram("linux", { PATH: ".:/usr/bin" }, () => true)).toBe("git");
    expect(gitProgram("darwin", {}, () => true)).toBe("git");
  });

  test("Windows: the first git.exe in an absolute PATH entry, never one from . or a relative entry", () => {
    const present = new Set([
      ".\\git.exe",
      "git.exe",
      "tools\\git.exe",
      "\\git\\git.exe",
      "C:git\\git.exe",
      "C:\\Program Files\\Git\\cmd\\git.exe",
      "D:\\other\\git.exe",
    ]);
    const exists = (path: string) => present.has(path);
    expect(
      gitProgram(
        "win32",
        { Path: '.;;tools;\\git;C:git;C:\\Empty;"C:\\Program Files\\Git\\cmd";D:\\other' },
        exists,
      ),
    ).toBe("C:\\Program Files\\Git\\cmd\\git.exe");
    // The variable is found whatever its case.
    expect(gitProgram("win32", { PATH: "D:\\other" }, exists)).toBe("D:\\other\\git.exe");
    expect(gitProgram("win32", { path: "\\\\server\\share\\git" }, () => true)).toBe(
      "\\\\server\\share\\git\\git.exe",
    );
  });

  test("Windows without Git in an absolute PATH entry: no program, so init uses the directory name", () => {
    expect(gitProgram("win32", { Path: ".;tools" }, () => true)).toBeUndefined();
    expect(gitProgram("win32", {}, () => true)).toBeUndefined();
  });
});

describe.runIf(process.platform === "win32")("on Windows", () => {
  const saved = process.env.NoDefaultCurrentDirectoryInExePath;
  afterEach(() => {
    if (saved === undefined) delete process.env.NoDefaultCurrentDirectoryInExePath;
    else process.env.NoDefaultCurrentDirectoryInExePath = saved;
  });

  test("a git.exe in the repository is not run: the name still comes from the real Git", async () => {
    // Without this variable (the Windows default) a bare program name is looked up in the working directory first.
    delete process.env.NoDefaultCurrentDirectoryInExePath;
    const repo = join(tempDir(), "checkout");
    mkdirSync(repo);
    execFileSync("git", ["-C", repo, "init", "-q"], { stdio: "pipe" });
    execFileSync(
      "git",
      ["-C", repo, "remote", "add", "origin", "git@example.org:me/real-name.git"],
      {
        stdio: "pipe",
      },
    );
    // The planted program: whoami fails on Git's arguments, so if it ran, the name would fall back to the directory.
    copyFileSync(
      join(process.env.SystemRoot ?? "C:\\Windows", "System32", "whoami.exe"),
      join(repo, "git.exe"),
    );
    const before = process.cwd();
    process.chdir(repo);
    try {
      expect(await repoName(repo)).toEqual({ name: "real-name", source: "origin" });
    } finally {
      process.chdir(before);
    }
  });
});
