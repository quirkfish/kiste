import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import type { Asset, Version } from "@kiste/api";
import { describe, expect, test } from "vitest";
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

const env = { KISTE_SERVER: SERVER, KISTE_TOKEN: TOKEN };
const API = "/api/v1";
const CONTENT = "GLB content of anchor";

const versionOf = (content: string, path = "anchor.glb", number = 2): Version => ({
  ...VERSION,
  number,
  files: [
    {
      path,
      sha256: sha256Of(content),
      role: "main",
      size: Buffer.byteLength(content),
      mime: "model/gltf-binary",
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
    expect((await pull("textures\\..\\..\\passwd")).code).toBe(0);
    const dots = await pull("textures\\..");
    expect(dots.code).toBe(1);
    expect(dots.stderr).toContain("not usable as a local name");
    expect((await pull("x/\u001b]0;pwned\u0007.glb")).code).toBe(1);
    // Only the harmless name is in the directory, nothing outside it.
    expect(listing(dir)).toEqual(["passwd"]);
    expect(listing(join(dir, ".."))).not.toContain("passwd");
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
