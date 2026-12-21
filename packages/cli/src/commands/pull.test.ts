import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import type { Asset, Version } from "@quirkfish/kiste-api";
import { describe, expect, test } from "vitest";
import { mimeOfPath } from "../mime.ts";
import {
  ASSET,
  json,
  kiste,
  recordingFetch,
  SERVER,
  sha256Of,
  TOKEN,
  tempDir,
  VERSION,
} from "../testing.ts";
import { unsafeName } from "./pull.ts";

const env = { KISTE_SERVER: SERVER, KISTE_TOKEN: TOKEN };
const API = "/api/v1";
const CONTENT = "GLB content of anchor";

const versionOf = (
  content: string,
  path = "anchor.glb",
  number = 2,
  mime = "model/gltf-binary",
): Version => ({
  ...VERSION,
  number,
  files: [
    {
      path,
      sha256: sha256Of(content),
      role: "main",
      size: Buffer.byteLength(content),
      mime,
    },
  ],
});

/** A server with one asset and its versions; `served` is what the download actually delivers. */
function pullServer(
  options: {
    asset?: Asset;
    versions?: Version[];
    served?: (version: number, path: string) => string | undefined;
  } = {},
) {
  const { asset = ASSET, versions = [versionOf(CONTENT)] } = options;
  const served = options.served ?? (() => CONTENT);
  return recordingFetch({
    [`GET ${API}/assets/by-ref`]: (r) =>
      r.query.get("ref") === asset.ref
        ? json(asset)
        : json({ error: { code: "not_found", message: "Asset not found" } }, 404),
    ...Object.fromEntries(
      versions.flatMap((version) => {
        const base = `${API}/assets/${asset.id}/versions/${version.number}`;
        return [
          [`GET ${base}`, () => json(version)],
          ...version.files.map((file) => [
            `GET ${base}/files/${file.path.split("/").map(encodeURIComponent).join("/")}`,
            () => {
              const body = served(version.number, file.path);
              return body === undefined
                ? json({ error: { code: "not_found", message: "gone" } }, 404)
                : new Response(body, { headers: { "Content-Type": file.mime } });
            },
          ]),
        ] as const;
      }),
    ),
  });
}

/** Everything in `dir`, sorted by name. */
const listing = (dir: string) => readdirSync(dir).sort();

describe("pull", () => {
  test("downloads the current version to -o, checks the hash and reports path, size and hash", async () => {
    const dir = tempDir();
    const target = join(dir, "geholt.glb");
    const { fetch, requests } = pullServer();
    const result = await kiste(["pull", "space/anchor", "-o", target], { env, fetch });
    expect(result.code).toBe(0);
    expect(readFileSync(target, "utf8")).toBe(CONTENT);
    expect(result.stdout).toBe(
      `Saved space/anchor version 2 to ${target} (21 B, sha256 ${sha256Of(CONTENT).slice(0, 12)}…)\n`,
    );
    expect(result.stderr).toBe("");
    expect(requests.map((r) => `${r.method} ${r.path}`)).toEqual([
      `GET ${API}/assets/by-ref`,
      `GET ${API}/assets/a1/versions/2`,
      `GET ${API}/assets/a1/versions/2/files/anchor.glb`,
    ]);
    // No temp file is left behind.
    expect(listing(dir)).toEqual(["geholt.glb"]);
  });

  test("--json: reference, version, file name, path, size and hash", async () => {
    const dir = tempDir();
    const target = join(dir, "a.glb");
    const result = await kiste(["pull", "space/anchor", "-o", target, "--json"], {
      env,
      fetch: pullServer().fetch,
    });
    expect(JSON.parse(result.stdout)).toEqual({
      ref: "space/anchor",
      version: 2,
      file: "anchor.glb",
      path: target,
      size: 21,
      sha256: sha256Of(CONTENT),
      recorded: null,
    });
    expect(result.stderr).toBe("");
  });

  test("--version n downloads that version, not the current one", async () => {
    const dir = tempDir();
    const target = join(dir, "v1.glb");
    const { fetch, requests } = pullServer({
      versions: [versionOf("first draft", "anchor.glb", 1), versionOf(CONTENT)],
      served: (n) => (n === 1 ? "first draft" : CONTENT),
    });
    const result = await kiste(["pull", "space/anchor", "--version", "1", "-o", target], {
      env,
      fetch,
    });
    expect(result.code).toBe(0);
    expect(readFileSync(target, "utf8")).toBe("first draft");
    expect(requests.at(-1)?.path).toBe(`${API}/assets/a1/versions/1/files/anchor.glb`);
  });

  describe("-o directory: the file name comes from the version's path", () => {
    const nested = () => pullServer({ versions: [versionOf(CONTENT, "textures/hull.glb")] }).fetch;

    test("an existing directory", async () => {
      const dir = tempDir();
      const result = await kiste(["pull", "space/anchor", "-o", dir], { env, fetch: nested() });
      expect(result.code).toBe(0);
      expect(result.stdout).toContain(`to ${join(dir, "hull.glb")} `);
      expect(listing(dir)).toEqual(["hull.glb"]);
      expect(readFileSync(join(dir, "hull.glb"), "utf8")).toBe(CONTENT);
    });

    test("a directory with a trailing /, and a second run does not replace the file without --force", async () => {
      const dir = tempDir();
      const first = await kiste(["pull", "space/anchor", "-o", `${dir}/`], {
        env,
        fetch: nested(),
      });
      expect(first.code).toBe(0);
      expect(readFileSync(join(dir, "hull.glb"), "utf8")).toBe(CONTENT);

      const second = await kiste(["pull", "space/anchor", "-o", `${dir}/`], {
        env,
        fetch: nested(),
      });
      expect(second.code).toBe(1);
      expect(second.stdout).toBe("");
      expect(second.stderr).toBe(
        `kiste: ${join(dir, "hull.glb")} already exists. Use --force to overwrite it.\n`,
      );
      expect(listing(dir)).toEqual(["hull.glb"]);
    });

    test("a directory with a trailing / that does not exist: usage error", async () => {
      const dir = tempDir();
      const result = await kiste(["pull", "space/anchor", "-o", `${join(dir, "missing")}/`], {
        env,
        fetch: nested(),
      });
      expect(result.code).toBe(2);
      expect(result.stderr).toContain("does not exist");
    });
  });

  describe("hash check", () => {
    test("if the content differs: exit 1, no file, no temp file", async () => {
      const dir = tempDir();
      const target = join(dir, "broken.glb");
      const { fetch } = pullServer({ served: () => "something else entirely" });
      const result = await kiste(["pull", "space/anchor", "-o", target], { env, fetch });
      expect(result.code).toBe(1);
      expect(result.stdout).toBe("");
      expect(result.stderr).toContain("does not match the SHA-256");
      expect(result.stderr).toContain("Nothing was saved");
      expect(existsSync(target)).toBe(false);
      expect(listing(dir)).toEqual([]);

      const machine = await kiste(["pull", "space/anchor", "-o", target, "--json"], { env, fetch });
      expect(JSON.parse(machine.stdout).error.code).toBe("hash_mismatch");
      expect(machine.stderr).toBe("");
    });

    test("an existing target stays unchanged on a mismatch, even with --force", async () => {
      const dir = tempDir();
      const target = join(dir, "old.glb");
      writeFileSync(target, "old content");
      const { fetch } = pullServer({ served: () => "falsch" });
      const result = await kiste(["pull", "space/anchor", "-o", target, "--force"], { env, fetch });
      expect(result.code).toBe(1);
      expect(readFileSync(target, "utf8")).toBe("old content");
      expect(listing(dir)).toEqual(["old.glb"]);
    });

    test("same size, different content: rejected as well", async () => {
      const dir = tempDir();
      const same = "X".repeat(Buffer.byteLength(CONTENT));
      const result = await kiste(["pull", "space/anchor", "-o", join(dir, "x.glb")], {
        env,
        fetch: pullServer({ served: () => same }).fetch,
      });
      expect(result.code).toBe(1);
      expect(listing(dir)).toEqual([]);
    });
  });

  describe("existing file", () => {
    test("without --force: error, the file stays, nothing is even downloaded", async () => {
      const dir = tempDir();
      const target = join(dir, "da.glb");
      writeFileSync(target, "old content");
      const { fetch, requests } = pullServer();
      const result = await kiste(["pull", "space/anchor", "-o", target], { env, fetch });
      expect(result.code).toBe(1);
      expect(result.stderr).toContain("already exists. Use --force to overwrite it.");
      expect(readFileSync(target, "utf8")).toBe("old content");
      expect(requests.some((r) => r.path.includes("/files/"))).toBe(false);
    });

    test("a target that appears during the download is never overwritten without --force (#54)", async () => {
      const dir = tempDir();
      const target = join(dir, "late.glb");
      // Another process creates the file while the download runs: placing the result (`link`, not check + `rename`)
      // fails atomically, the other file stays, and no temporary file is left behind.
      const { fetch } = pullServer({
        served: () => {
          writeFileSync(target, "someone else");
          return CONTENT;
        },
      });
      const result = await kiste(["pull", "space/anchor", "-o", target], { env, fetch });
      expect(result.code).toBe(1);
      expect(result.stderr).toContain("already exists. Use --force to overwrite it.");
      expect(readFileSync(target, "utf8")).toBe("someone else");
      expect(listing(dir)).toEqual(["late.glb"]);
    });

    test("without --force a fresh target gets the file and no temporary file remains", async () => {
      const dir = tempDir();
      const target = join(dir, "fresh.glb");
      const result = await kiste(["pull", "space/anchor", "-o", target], {
        env,
        fetch: pullServer().fetch,
      });
      expect(result.code).toBe(0);
      expect(readFileSync(target, "utf8")).toBe(CONTENT);
      expect(listing(dir)).toEqual(["fresh.glb"]);
    });

    test("with --force: overwritten", async () => {
      const dir = tempDir();
      const target = join(dir, "da.glb");
      writeFileSync(target, "old content");
      const result = await kiste(["pull", "space/anchor", "-o", target, "--force"], {
        env,
        fetch: pullServer().fetch,
      });
      expect(result.code).toBe(0);
      expect(readFileSync(target, "utf8")).toBe(CONTENT);
      expect(listing(dir)).toEqual(["da.glb"]);
    });

    test("a directory at the target can never be overwritten", async () => {
      const dir = tempDir();
      mkdirSync(join(dir, "anchor.glb"));
      const result = await kiste(["pull", "space/anchor", "-o", `${dir}/`, "--force"], {
        env,
        fetch: pullServer().fetch,
      });
      expect(result.code).toBe(1);
      expect(result.stderr).toContain("is a directory");
    });
  });

  test("the version's path comes from the server: only the last part becomes the name, never `..` or control characters", async () => {
    const dir = tempDir();
    const pull = (path: string) =>
      kiste(["pull", "space/anchor", "-o", `${dir}/`], {
        env,
        fetch: pullServer({ versions: [versionOf(CONTENT, path)] }).fetch,
      });
    expect((await pull("textures\\..\\..\\passwd.glb")).code).toBe(0);
    const dots = await pull("textures\\..");
    expect(dots.code).toBe(1);
    expect(dots.stderr).toContain("not usable as a local name");
    expect((await pull("x/\u001b]0;pwned\u0007.glb")).code).toBe(1);
    // Only the harmless name is in the directory, nothing outside it.
    expect(listing(dir)).toEqual(["passwd.glb"]);
    expect(listing(join(dir, ".."))).not.toContain("passwd.glb");
  });

  describe("a name from the server becomes a local file name only if it is a harmless media file name", () => {
    // The names written in the proof of the security review (#16), and media-looking variants of the name rules.
    const DANGEROUS = [
      ".pnpmfile.cjs",
      ".npmrc",
      ".yarnrc.yml",
      ".envrc",
      "CLAUDE.md",
      "AGENTS.md",
      ".mcp.json",
      "conftest.py",
      "Makefile",
      ".gitattributes",
      "CON",
      "NUL.txt",
      "a.txt:stream",
      "trailing.",
      "-rf",
      "soft\u00adhyphen.png",
      "kiste.json",
      "KISTE.JSON",
      ".hidden.png",
      "-rf.png",
      "a.png:stream",
      "a:b.png",
      "trailing.png.",
      "space.png ",
      "con.png",
      "Nul .glb",
      "COM1.wav",
      "lpt9.mp4",
      "COM\u00b9.png",
      "conin$.png",
      "zero\u200bwidth.png",
      "variation\ufe0f.png",
      "filler\u3164.png",
      "braille\u2800.png",
    ];

    test.each(DANGEROUS)("%j is refused, whatever type the uploader claims", (name) => {
      for (const mime of [mimeOfPath(name), "image/png", "model/gltf-binary", "audio/wav"]) {
        expect(unsafeName(name, mime)).toBeDefined();
      }
    });

    test.each([
      ["hull.png", "image/png"],
      ["Hull Final (2).JPG", "image/jpeg"],
      ["icon.svg", "image/svg+xml"],
      ["laser.wav", "audio/wav"],
      ["theme.ogg", "audio/ogg"],
      ["intro.mp4", "video/mp4"],
      ["anchor.glb", "model/gltf-binary"],
      ["anchor.gltf", "model/gltf+json"],
      ["ship.fbx", "application/octet-stream"],
      ["ship.blend", "application/x-blender"],
      ["ship.obj", "model/obj"],
    ])("%j (%s) keeps its name", (name, mime) => {
      expect(unsafeName(name, mime)).toBeUndefined();
    });

    test.each([
      // The extension does not fit the type the server has on record.
      ["hull.png", "audio/wav"],
      ["laser.wav", "image/png"],
      ["hull.png", "application/octet-stream"],
      // Not a media file.
      ["notes.txt", "text/plain"],
      ["data.json", "application/json"],
      ["script.gd", "text/plain"],
      ["setup.exe", "application/octet-stream"],
      ["evil.py", "model/gltf-binary"],
    ])("%j (%s) needs -o", (name, mime) => {
      expect(unsafeName(name, mime)).toBeDefined();
    });

    const serverWith = (path: string, mime: string) =>
      pullServer({
        versions: [versionOf(CONTENT, path, 2, mime)],
      }).fetch;

    test("without -o or with -o <directory>: nothing is written, not even into a kiste.json, and the message names -o", async () => {
      const dir = tempDir();
      writeFileSync(join(dir, "kiste.json"), '{"version":1,"projects":[],"assets":[]}\n');
      const manifest = readFileSync(join(dir, "kiste.json"), "utf8");
      const before = process.cwd();
      process.chdir(dir);
      try {
        for (const name of [".pnpmfile.cjs", "CLAUDE.md", "kiste.json", "Makefile", "-rf"]) {
          for (const output of [[], ["-o", `${dir}/`]]) {
            const result = await kiste(["pull", "space/anchor", ...output], {
              env,
              fetch: serverWith(`sub/${name}`, "image/png"),
            });
            expect(result.code).toBe(1);
            expect(result.stderr).toContain("not usable as a local name");
            expect(result.stderr).toContain("-o <file>");
            const machine = await kiste(["pull", "space/anchor", ...output, "--json"], {
              env,
              fetch: serverWith(`sub/${name}`, "image/png"),
            });
            expect(JSON.parse(machine.stdout).error.code).toBe("invalid_name");
          }
        }
      } finally {
        process.chdir(before);
      }
      expect(listing(dir)).toEqual(["kiste.json"]);
      expect(readFileSync(join(dir, "kiste.json"), "utf8")).toBe(manifest);
    });

    test("with -o <file> the same version is saved under the chosen name", async () => {
      const dir = tempDir();
      const target = join(dir, "pnpmfile-from-kiste.txt");
      const result = await kiste(["pull", "space/anchor", "-o", target], {
        env,
        fetch: serverWith(".pnpmfile.cjs", "text/javascript"),
      });
      expect(result.code).toBe(0);
      expect(listing(dir)).toEqual(["pnpmfile-from-kiste.txt"]);
    });

    test.each([
      ["hull.png", "image/png"],
      ["laser.wav", "audio/wav"],
      ["intro.mp4", "video/mp4"],
      ["anchor.glb", "model/gltf-binary"],
    ])("an image, audio, video and model file still keeps its name: %s", async (name, mime) => {
      const dir = tempDir();
      const result = await kiste(["pull", "space/anchor", "-o", `${dir}/`], {
        env,
        fetch: serverWith(`textures/${name}`, mime),
      });
      expect(result.code).toBe(0);
      expect(listing(dir)).toEqual([name]);
    });
  });

  test("a download that breaks off leaves neither file nor temp file", async () => {
    const dir = tempDir();
    const target = join(dir, "halb.glb");
    const base = pullServer();
    const fetch: typeof globalThis.fetch = async (input, init) => {
      const response = await base.fetch(input, init);
      if (
        !new URL(input instanceof Request ? input.url : String(input)).pathname.includes("/files/")
      ) {
        return response;
      }
      // One part arrives, then the connection drops.
      const stream = new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode("GLB-Inh"));
          controller.error(new TypeError("terminated", { cause: { code: "UND_ERR_SOCKET" } }));
        },
      });
      return new Response(stream);
    };
    const result = await kiste(["pull", "space/anchor", "-o", target, "--json"], { env, fetch });
    expect(result.code).toBe(1);
    expect(JSON.parse(result.stdout).error.code).toBe("network");
    expect(listing(dir)).toEqual([]);
  });

  test("Ctrl+C in the middle of the download: exit 1, nothing is left behind", async () => {
    const dir = tempDir();
    const controller = new AbortController();
    const base = pullServer();
    const fetch: typeof globalThis.fetch = async (input, init) => {
      const response = await base.fetch(input, init);
      if (
        !new URL(input instanceof Request ? input.url : String(input)).pathname.includes("/files/")
      ) {
        return response;
      }
      const stream = new ReadableStream({
        start(c) {
          c.enqueue(new TextEncoder().encode("GLB-Inh"));
          // The rest never comes; the cancellation ends the stream.
          init?.signal?.addEventListener("abort", () => c.error(init.signal?.reason));
          queueMicrotask(() => controller.abort());
        },
      });
      return new Response(stream);
    };
    const result = await kiste(["pull", "space/anchor", "-o", join(dir, "x.glb")], {
      env,
      fetch,
      signal: controller.signal,
    });
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("kiste: Cancelled");
    expect(listing(dir)).toEqual([]);
  });

  test("further files of the version: a hint, the main file is saved", async () => {
    const dir = tempDir();
    const version = versionOf(CONTENT);
    version.files.push({
      path: "texture.png",
      sha256: sha256Of("png"),
      role: "extra",
      size: 3,
      mime: "image/png",
    });
    const result = await kiste(["pull", "space/anchor", "-o", join(dir, "a.glb")], {
      env,
      fetch: pullServer({ versions: [version] }).fetch,
    });
    expect(result.code).toBe(0);
    expect(result.stderr).toContain("1 more file (texture.png); pull saves only the main file");
    expect(listing(dir)).toEqual(["a.glb"]);
  });

  test("errors: unknown asset, unknown version, asset without a current version", async () => {
    const dir = tempDir();
    const { fetch } = pullServer();
    const unknown = await kiste(["pull", "space/does-not-exist", "-o", join(dir, "x")], {
      env,
      fetch,
    });
    expect(unknown.code).toBe(1);
    expect(unknown.stderr).toContain("Asset space/does-not-exist not found");
    const noVersion = await kiste(
      ["pull", "space/anchor", "--version", "9", "-o", join(dir, "x")],
      {
        env,
        fetch,
      },
    );
    expect(noVersion.code).toBe(1);
    expect(noVersion.stderr).toContain("Version 9 of space/anchor not found");

    const set = { ...ASSET, kind: "candidate_set", currentVersion: null } as Asset;
    const empty = await kiste(["pull", "space/anchor", "-o", join(dir, "x")], {
      env,
      fetch: pullServer({ asset: set }).fetch,
    });
    expect(empty.code).toBe(1);
    expect(empty.stderr).toContain(
      "has no current version (it is a candidate set). Pass --version <n>.",
    );
    expect(listing(dir)).toEqual([]);
  });

  test("usage errors (exit 2, without a request)", async () => {
    const dir = tempDir();
    const { fetch, requests } = pullServer();
    for (const [argv, message] of [
      [["pull"], /exactly one argument/],
      [["pull", "a/b", "c/d"], /exactly one argument/],
      [["pull", "anchor"], /project\/asset/],
      [
        ["pull", "space/anchor", "--version", "0"],
        /--version must be a whole number from 1 or more/,
      ],
      [["pull", "space/anchor", "--version", "one"], /--version must be a whole number/],
      [
        ["pull", "space/anchor", "-o", join(dir, "missing", "x.glb")],
        /directory .* does not exist/,
      ],
    ] as const) {
      const result = await kiste([...argv], { env, fetch });
      expect(result.code, argv.join(" ")).toBe(2);
      expect(result.stderr).toMatch(message);
    }
    expect(requests).toEqual([]);
  });

  test("version paths with control characters reach the terminal only escaped (hint about further files)", async () => {
    const dir = tempDir();
    const esc = String.fromCharCode(0x1b);
    const version = versionOf(CONTENT);
    version.files.push({
      path: `x/${esc}[2J${esc}]0;pwned${String.fromCharCode(7)}\nkiste: forged.png`,
      sha256: sha256Of("png"),
      role: "extra",
      size: 3,
      mime: "image/png",
    });
    const result = await kiste(["pull", "space/anchor", "-o", join(dir, "a.glb")], {
      env,
      fetch: pullServer({ versions: [version] }).fetch,
    });
    expect(result.code).toBe(0);
    expect(result.stderr).not.toContain(esc);
    // One line, no injected second hint.
    expect(result.stderr.trimEnd().split("\n")).toHaveLength(1);
    expect(result.stderr).toContain("pull saves only the main file");
  });

  test("server messages with control characters reach the terminal only escaped", async () => {
    const dir = tempDir();
    const esc = String.fromCharCode(0x1b);
    const { fetch } = recordingFetch({
      [`GET ${API}/assets/by-ref`]: () =>
        json({ error: { code: "x", message: `${esc}[2Jgone\nkiste: forged` } }, 500),
    });
    const human = await kiste(["pull", "space/anchor", "-o", join(dir, "x")], { env, fetch });
    expect(human.code).toBe(1);
    expect(human.stderr).not.toContain(esc);
    expect(human.stderr.trimEnd().split("\n")).toHaveLength(1);
    const machine = await kiste(["pull", "space/anchor", "-o", join(dir, "x"), "--json"], {
      env,
      fetch,
    });
    expect(machine.stdout).not.toContain(esc);
    expect(JSON.parse(machine.stdout).error.message).toContain(`${esc}[2Jgone`);
  });

  test("a raw network error object with code and syscall is not reported as “Cannot write”", async () => {
    const dir = tempDir();
    const base = pullServer();
    const fetch: typeof globalThis.fetch = async (input, init) => {
      const response = await base.fetch(input, init);
      if (
        !new URL(input instanceof Request ? input.url : String(input)).pathname.includes("/files/")
      ) {
        return response;
      }
      const reset = Object.assign(new Error("read ECONNRESET"), {
        code: "ECONNRESET",
        syscall: "read",
      });
      return new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode("GLB-Inh"));
            controller.error(reset);
          },
        }),
      );
    };
    const result = await kiste(["pull", "space/anchor", "-o", join(dir, "x.glb"), "--json"], {
      env,
      fetch,
    });
    expect(result.code).toBe(1);
    const { error } = JSON.parse(result.stdout);
    expect(error.code).not.toBe("file");
    expect(error.message).not.toContain("Cannot write");
    expect(error.message).toContain("ECONNRESET");
    expect(listing(dir)).toEqual([]);
  });

  // As root (some CI containers) there is no EACCES, and on Windows `chmod` does not lock a directory.
  test.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "a file system error on creation is “Cannot write” with the code, without system paths",
    async () => {
      const dir = tempDir();
      const locked = join(dir, "gesperrt");
      mkdirSync(locked);
      chmodSync(locked, 0o500);
      try {
        const result = await kiste(
          ["pull", "space/anchor", "-o", join(locked, "x.glb"), "--json"],
          {
            env,
            fetch: pullServer().fetch,
          },
        );
        expect(result.code).toBe(1);
        expect(JSON.parse(result.stdout).error).toEqual({
          code: "file",
          message: `Cannot write ${join(locked, "x.glb")} (EACCES).`,
        });
      } finally {
        chmodSync(locked, 0o700);
      }
    },
  );

  test("the token appears in no output", async () => {
    const dir = tempDir();
    const { fetch } = recordingFetch({
      [`GET ${API}/assets/by-ref`]: () =>
        json({ error: { code: "x", message: `Bearer ${TOKEN}` } }, 500),
    });
    for (const extra of [[], ["--json"]]) {
      const result = await kiste(["pull", "space/anchor", "-o", join(dir, "x"), ...extra], {
        env,
        fetch,
      });
      expect(result.code).toBe(1);
      expect(result.stdout + result.stderr).not.toContain(TOKEN);
    }
  });
});
