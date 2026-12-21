// The CLI as a whole, as a user gets it: build it with Vite, download it from a real server (`GET /cli/kiste.mjs`)
// and run it with `node kiste.mjs …` in an empty directory, without a repo and without npm. The bundle is built here
// (in a temp directory, `packages/cli/dist` stays untouched) so `pnpm test` works without a prior `pnpm build` and the
// test checks the build too.
import { type ChildProcess, spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { type AddressInfo, createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { serve } from "@hono/node-server";
import { PROJECT_COLORS } from "@kiste/core";
import { schema } from "@kiste/core/db";
import { DIRECT_UPLOAD_LIMIT } from "@quirkfish/kiste-api";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import cliPkg from "../../../packages/cli/package.json" with { type: "json" };
import pkg from "../package.json" with { type: "json" };
import { TEST_TOKEN, testApp } from "./testing.ts";

const cliDir = fileURLToPath(new URL("../../../packages/cli", import.meta.url));
const root = mkdtempSync(join(tmpdir(), "kiste-cli-e2e-"));
const posix = process.platform !== "win32";

let server: ReturnType<typeof serve>;
let baseUrl: string;
let t: ReturnType<typeof testApp>;

/**
 * Builds the CLI into `outDir`. The build and every start of Node take several seconds on slow CI runners; hence the
 * generous time limits further down.
 */
function buildCli(outDir: string) {
  const vite = join(
    dirname(createRequire(join(cliDir, "package.json")).resolve("vite/package.json")),
    "bin",
    "vite.js",
  );
  return new Promise<void>((resolve, reject) => {
    const child = spawn(process.execPath, [vite, "build", "--outDir", outDir], { cwd: cliDir });
    let output = "";
    child.stdout.on("data", (d) => (output += d));
    child.stderr.on("data", (d) => (output += d));
    child.on("exit", (code) =>
      code === 0 ? resolve() : reject(new Error(`vite build: ${code}\n${output}`)),
    );
  });
}

/** Every request to the server, so tests see what the CLI sent (`offset`: `Upload-Offset` with tus). */
const requestLog: { method: string; path: string; offset: string | null }[] = [];
/** Intercepts a request: a response replaces the server's, `undefined` lets it through. */
let interceptor: ((req: Request) => Promise<Response | undefined> | undefined) | undefined;

beforeAll(async () => {
  const bundleDir = join(root, "build");
  await buildCli(bundleDir);
  t = testApp({ cliBundle: join(bundleDir, "kiste.mjs") });
  server = serve({
    fetch: async (req, env) => {
      requestLog.push({
        method: req.method,
        path: new URL(req.url).pathname,
        offset: req.headers.get("upload-offset"),
      });
      return (await interceptor?.(req)) ?? t.app.fetch(req, env);
    },
    port: 0,
    hostname: "127.0.0.1",
  });
  await new Promise((resolve) => server.once("listening", resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}, 120_000);

afterAll(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  t?.db.$client.close();
  rmSync(root, { recursive: true, force: true });
  if (t) rmSync(dirname(t.dataDir), { recursive: true, force: true });
});

/** An empty directory with `kiste.mjs` freshly loaded from the server, plus an empty configuration directory. */
async function download() {
  const dir = mkdtempSync(join(root, "download-"));
  const res = await fetch(`${baseUrl}/cli/kiste.mjs`);
  expect(res.status).toBe(200);
  writeFileSync(join(dir, "kiste.mjs"), Buffer.from(await res.arrayBuffer()));
  const config = join(dir, ".config");
  mkdirSync(config);
  return { dir, config, res };
}

/**
 * `node kiste.mjs <args>` in `dir`. Asynchronous, because the server runs in this process. The environment is empty
 * except for the bare necessities, so neither KISTE_* nor the developer's home leak in.
 */
function kiste(
  dir: string,
  args: string[],
  options: {
    env?: Record<string, string>;
    stdin?: string;
    config?: string;
    /** Gets the child process right after the start, e.g. to send it a signal. */
    onStart?: (child: ChildProcess) => void;
  } = {},
) {
  return new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve, reject) => {
    const config = options.config ?? join(dir, ".config");
    const child = spawn(process.execPath, ["kiste.mjs", ...args], {
      cwd: dir,
      env: {
        PATH: process.env.PATH ?? "",
        HOME: dir,
        XDG_CONFIG_HOME: config,
        // On Windows the same places: home, sign-in and upload state. Without them `os.homedir()` would take the real
        // profile of the developer, and `login` would write into their `%APPDATA%`. Without `SystemRoot` parts of Node fail there.
        USERPROFILE: dir,
        APPDATA: config,
        LOCALAPPDATA: join(dir, ".local", "state"),
        ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}),
        ...options.env,
      },
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, stdout, stderr }));
    child.stdin.end(options.stdin ?? "");
    options.onStart?.(child);
  });
}

const adminEnv = () => ({ KISTE_SERVER: baseUrl, KISTE_TOKEN: TEST_TOKEN });

// Every test starts at least one Node process; 60 s instead of Vitest's 5 s because CI runners are slow.
describe("kiste.mjs, loaded from the server", { timeout: 60_000 }, () => {
  test("runs with `node kiste.mjs whoami` in an empty directory", async () => {
    const { dir, res } = await download();
    expect(res.headers.get("content-type")).toBe("text/javascript; charset=utf-8");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("cache-control")).toBe("no-cache");
    expect(res.headers.get("content-length")).toBe(String(statSync(join(dir, "kiste.mjs")).size));
    // The bundle starts with the shebang and the license header (packages/cli/vite.config.ts, ADR 0030).
    const code = readFileSync(join(dir, "kiste.mjs"), "utf8");
    const header = code.slice(0, code.indexOf("*/") + 2).split("\n");
    expect(header[0]).toBe("#!/usr/bin/env node");
    expect(header[1]).toBe("/*!");
    expect(header.join("\n")).toContain(
      `Kiste CLI ${cliPkg.version} - https://github.com/quirkfish/kiste`,
    );
    expect(header.join("\n")).toContain("Copyright (c) 2026 Rainer Wiegand / Quirkfish");
    expect(header.join("\n")).toContain("SPDX-License-Identifier: AGPL-3.0-only");
    expect(header.join("\n")).toContain("GNU Affero General");
    expect(code.trimEnd()).toMatch(/\nThird-party licenses\n[\s\S]*\*\/$/);
    expect(readdirSync(dir).sort()).toEqual([".config", "kiste.mjs"]);

    const human = await kiste(dir, ["whoami"], { env: adminEnv() });
    expect(human.code).toBe(0);
    expect(human.stdout).toContain(`Server:   ${baseUrl}`);
    expect(human.stdout).toContain("Auth:     admin token");
    expect(human.stderr).toBe("");

    const machine = await kiste(dir, ["whoami", "--json"], { env: adminEnv() });
    expect(machine.code).toBe(0);
    expect(JSON.parse(machine.stdout)).toMatchObject({
      server: baseUrl,
      auth: "admin",
      user: null,
    });
    expect(machine.stderr).toBe("");
    for (const output of [human, machine]) {
      expect(output.stdout + output.stderr).not.toContain(TEST_TOKEN);
    }
    // The CLI writes nothing next to itself: neither configuration nor intermediate files.
    expect(readdirSync(dir).sort()).toEqual([".config", "kiste.mjs"]);
    expect(readdirSync(join(dir, ".config"))).toEqual([]);
  });

  test("login with an agent token: file 0600, then whoami without environment variables", async () => {
    const bot = t.agent("cli-bot");
    const { token } = t.token(bot.id, { scopes: ["read"], name: "cli-test" });
    const { dir, config } = await download();

    const login = await kiste(dir, ["login", baseUrl], { stdin: `${token}\n` });
    expect(login.code).toBe(0);
    expect(login.stdout).toContain(`Logged in to ${baseUrl}`);
    expect(login.stdout).toContain("@cli-bot");

    const file = join(config, "kiste", "config.json");
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({
      current: baseUrl,
      servers: { [baseUrl]: { token } },
    });
    if (posix) {
      expect(statSync(file).mode & 0o777).toBe(0o600);
      expect(statSync(dirname(file)).mode & 0o777).toBe(0o700);
    }
    expect(readdirSync(dirname(file))).toEqual(["config.json"]);

    const whoami = await kiste(dir, ["whoami", "--json"]);
    expect(whoami.code).toBe(0);
    expect(JSON.parse(whoami.stdout)).toMatchObject({
      server: baseUrl,
      auth: "token",
      user: { handle: "cli-bot", kind: "agent" },
      scopes: ["read"],
      token: { name: "cli-test" },
    });
    for (const output of [login, whoami]) {
      expect(output.stdout + output.stderr).not.toContain(token);
    }
  });

  test("errors: exit codes and JSON, the token never appears in the output", async () => {
    const { dir } = await download();
    const bot = t.agent("cli-bot-2");
    const { token } = t.token(bot.id);

    // Server not reachable: a port nobody listens on.
    const closed = await new Promise<number>((resolve) => {
      const probe = createServer().listen(0, "127.0.0.1", () => {
        const { port } = probe.address() as AddressInfo;
        probe.close(() => resolve(port));
      });
    });
    const unreachable = await kiste(dir, ["whoami", "--json"], {
      env: { KISTE_SERVER: `http://127.0.0.1:${closed}`, KISTE_TOKEN: token },
    });
    expect(unreachable.code).toBe(1);
    expect(JSON.parse(unreachable.stdout).error).toMatchObject({ code: "network" });
    expect(unreachable.stderr).toBe("");

    // The server rejects the token.
    const rejected = await kiste(dir, ["whoami", "--json"], {
      env: { KISTE_SERVER: baseUrl, KISTE_TOKEN: `${token}-wrong` },
    });
    expect(rejected.code).toBe(1);
    expect(JSON.parse(rejected.stdout).error).toMatchObject({ code: "unauthorized" });

    // Wrong usage, with and without --json, with a token set.
    const wrong = await kiste(dir, ["does-not-exist"], {
      env: { ...adminEnv(), KISTE_TOKEN: token },
    });
    expect(wrong.code).toBe(2);
    expect(wrong.stdout).toBe("");
    expect(wrong.stderr).toContain('Unknown command "does-not-exist"');
    const wrongJson = await kiste(dir, ["whoami", "--json", "--nope"], {
      env: { ...adminEnv(), KISTE_TOKEN: token },
    });
    expect(wrongJson.code).toBe(2);
    expect(JSON.parse(wrongJson.stdout).error.code).toBe("usage");

    // Not signed in.
    const anonymous = await kiste(dir, ["whoami"], { env: { KISTE_SERVER: baseUrl } });
    expect(anonymous.code).toBe(1);

    for (const output of [unreachable, rejected, wrong, wrongJson, anonymous]) {
      expect(output.stdout + output.stderr).not.toContain(token);
      expect(output.stdout + output.stderr).not.toContain(TEST_TOKEN);
    }
  });

  test("--version: the same version as the server, no warning", async () => {
    const { dir } = await download();
    const same = await kiste(dir, ["--version"], { env: { KISTE_SERVER: baseUrl } });
    expect(same.code).toBe(0);
    // The CLI's version is fixed in the bundle at build time (`define`), the server's comes from `/health`.
    expect(same.stdout).toBe(`kiste ${cliPkg.version}\nserver ${pkg.version} (${baseUrl})\n`);
    expect(same.stderr).toBe("");
    expect(existsSync(join(dir, ".config", "kiste"))).toBe(false);
  });
});

const sha256Of = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

/** The path of the file in the test server's blob store (`<data>/blobs/ab/cd/<sha256>`). */
const blobPath = (sha256: string) =>
  join(t.dataDir, "blobs", sha256.slice(0, 2), sha256.slice(2, 4), sha256);

// The asset commands (F-62) against the real server, with the built bundle in an empty directory. Every test starts
// several Node processes and uploads real files; 120 s instead of Vitest's 5 s because CI runners are slow.
describe("kiste.mjs: asset commands", { timeout: 120_000 }, () => {
  let cli: Awaited<ReturnType<typeof download>>;
  beforeAll(async () => {
    cli = await download();
  }, 60_000);

  /** Files next to `kiste.mjs` (the working directory of the calls). */
  const write = (name: string, data: Uint8Array | string) => {
    writeFileSync(join(cli.dir, name), data);
    return typeof data === "string" ? sha256Of(Buffer.from(data)) : sha256Of(data);
  };
  const run = (args: string[], env: Record<string, string> = adminEnv()) =>
    kiste(cli.dir, args, { env });

  test("push → search → show → pull: the fetched file has the same hash as the uploaded one", async () => {
    await t.api("POST", "/projects", { name: "Flow" });
    const original = randomBytes(300_000);
    const sha256 = write("anchor.bin", original);

    const pushed = await run([
      "push",
      "anchor.bin",
      "--new",
      "flow",
      "--note",
      "first draft",
      "--provenance",
      '{"prompt": "a blue anchor"}',
      "--json",
    ]);
    expect(pushed.code).toBe(0);
    expect(pushed.stderr).toBe("");
    expect(JSON.parse(pushed.stdout)).toMatchObject({
      ref: "flow/anchor",
      name: "anchor",
      currentVersion: 1,
    });

    // Found via the version's prompt, in both output forms.
    const found = await run(["search", "blue", "--project", "flow", "--json"]);
    expect(JSON.parse(found.stdout).items.map((hit: { ref: string }) => hit.ref)).toEqual([
      "flow/anchor",
    ]);
    const table = await run(["search", "blue"]);
    expect(table.code).toBe(0);
    expect(table.stdout).toMatch(/^REF\s+TYPE\s+STATUS\s+VERSION\s+COMMENTS\s+TAGS\s+NAME\n/);
    expect(table.stdout).toMatch(/flow\/anchor\s+other\s+draft\s+v1\s+0\s+anchor\n$/);

    const shown = await run(["show", "flow/anchor", "--json"]);
    expect(shown.code).toBe(0);
    const { asset, versions, comments } = JSON.parse(shown.stdout);
    expect(asset).toMatchObject({ ref: "flow/anchor", status: "draft", currentVersion: 1 });
    expect(versions).toHaveLength(1);
    expect(versions[0]).toMatchObject({
      number: 1,
      note: "first draft",
      provenance: { prompt: "a blue anchor" },
      files: [{ path: "anchor.bin", sha256, size: original.length, role: "main" }],
    });
    expect(comments).toEqual([]);
    expect((await run(["show", "flow/anchor"])).stdout).toContain("v1*      draft");

    // Fetch into another, empty directory. A .bin file does not keep the uploader's name (#16): -o names it.
    const other = await download();
    const unnamed = await kiste(other.dir, ["pull", "flow/anchor"], { env: adminEnv() });
    expect(unnamed.code).toBe(1);
    expect(unnamed.stderr).toContain("Choose one with -o <file>");
    const pulled = await kiste(other.dir, ["pull", "flow/anchor", "-o", "anchor.bin", "--json"], {
      env: adminEnv(),
    });
    expect(pulled.code).toBe(0);
    const out = join(other.dir, "anchor.bin");
    expect(JSON.parse(pulled.stdout)).toMatchObject({
      ref: "flow/anchor",
      version: 1,
      file: "anchor.bin",
      size: original.length,
      sha256,
    });
    expect(sha256Of(readFileSync(out))).toBe(sha256);
    // No temp file stays next to it.
    expect(readdirSync(other.dir).sort()).toEqual([".config", "anchor.bin", "kiste.mjs"]);

    // A second version; the first stays available with --version, and without --force nothing is overwritten.
    write("anchor.bin", randomBytes(1000));
    const second = await run(["push", "anchor.bin", "--asset", "flow/anchor", "--json"]);
    expect(second.code).toBe(0);
    expect(JSON.parse(second.stdout)).toMatchObject({ number: 2, status: "draft" });
    const again = await kiste(other.dir, ["pull", "flow/anchor", "-o", "anchor.bin"], {
      env: adminEnv(),
    });
    expect(again.code).toBe(1);
    expect(again.stderr).toContain("already exists");
    expect(sha256Of(readFileSync(out))).toBe(sha256);
    const first = await kiste(
      other.dir,
      ["pull", "flow/anchor", "--version", "1", "-o", "anchor.bin", "--force"],
      { env: adminEnv() },
    );
    expect(first.code).toBe(0);
    expect(sha256Of(readFileSync(out))).toBe(sha256);
    for (const output of [pushed, found, table, shown, pulled, second, again, first]) {
      expect(output.stdout + output.stderr).not.toContain(TEST_TOKEN);
    }
  });

  test("findability: push --new with description and tags → update --untag → search --any --sort approved names the approved asset first", async () => {
    await t.api("POST", "/projects", { name: "Chime" });
    write("expanse.mp3", "Expanse");
    write("nebula.mp3", "Nebula");
    write("storm.mp3", "Storm");

    const pushed = await run([
      "push",
      "expanse.mp3",
      "--new",
      "chime",
      "--description",
      "Calm background music for the space level",
      "--tag",
      "music",
      "--tag",
      "Style/Calm",
      "--tag",
      "ship",
      "--json",
    ]);
    expect(pushed.code).toBe(0);
    expect(JSON.parse(pushed.stdout)).toMatchObject({
      ref: "chime/expanse",
      type: "audio",
      description: "Calm background music for the space level",
      tags: ["music", "ship", "style/calm"],
    });
    expect(
      (
        await run([
          "push",
          "nebula.mp3",
          "--new",
          "chime",
          "--description",
          "Calm and wide",
          "--tag",
          "music",
        ])
      ).code,
    ).toBe(0);
    expect(
      (
        await run([
          "push",
          "storm.mp3",
          "--new",
          "chime",
          "--description",
          "Loud",
          "--tag",
          "music",
        ])
      ).code,
    ).toBe(0);
    expect((await run(["status", "chime/nebula", "approved"])).code).toBe(0);

    // `--untag` removes exactly this tag, also in other casing; the others stay.
    const untagged = await run(["update", "chime/expanse", "--untag", "SHIP"]);
    expect(untagged.code).toBe(0);
    expect(untagged.stdout).toContain("Tags: music, style/calm\n");
    const shown = await run(["show", "chime/expanse", "--json"]);
    expect(JSON.parse(shown.stdout).asset.tags).toEqual(["music", "style/calm"]);

    // By need: Expanse matches both words, Nebula one; but Nebula is approved and comes first.
    const found = await run([
      "search",
      "calm space",
      "--type",
      "audio",
      "--any",
      "--sort",
      "approved",
    ]);
    expect(found.code).toBe(0);
    const rows = found.stdout.split("\n");
    expect(rows[0]).toMatch(/^REF\s+TYPE\s+STATUS\s+VERSION\s+COMMENTS\s+TAGS\s+NAME$/);
    expect(rows[1]).toMatch(/^chime\/nebula\s+audio\s+approved\s+v1\s+0\s+music\s+nebula$/);
    expect(rows[2]).toBe("  Calm and wide");
    expect(rows[3]).toMatch(
      /^chime\/expanse\s+audio\s+draft\s+v1\s+0\s+music,style\/calm\s+expanse$/,
    );
    expect(rows[4]).toBe("  Calm background music for the space level");
    // Storm matches no word and is missing; without --any both words would have to occur.
    expect(rows).toHaveLength(6);
    const all = await run(["search", "calm space", "--type", "audio", "--json"]);
    expect(JSON.parse(all.stdout).items.map((hit: { ref: string }) => hit.ref)).toEqual([
      "chime/expanse",
    ]);

    // Tags and description are in the --json output of the search.
    const json = await run(["search", "space", "--any", "--sort", "approved", "--json"]);
    expect(JSON.parse(json.stdout).items[0]).toMatchObject({
      ref: "chime/expanse",
      description: "Calm background music for the space level",
      tags: ["music", "style/calm"],
    });

    // Invalid: exit 2, and nothing is created.
    const bad = await run([
      "push",
      "storm.mp3",
      "--new",
      "chime",
      "--name",
      "Broken",
      "--tag",
      "broken?",
    ]);
    expect(bad.code).toBe(2);
    expect(bad.stderr).toContain('--tag: "broken?" is not a valid tag');
    expect((await t.api("GET", "/assets?project=chime")).body.items).toHaveLength(3);
    for (const output of [pushed, untagged, shown, found, all, json, bad]) {
      expect(output.stdout + output.stderr).not.toContain(TEST_TOKEN);
    }
  });

  test(".blend with --rendition preview-glb=…: the version carries the rendition with the right hash", async () => {
    await t.api("POST", "/projects", { name: "Models" });
    // The content is only a placeholder; nobody reads it. The web app's E2E test checks the display in the 3D viewer
    // ("a .blend main file shows its uploaded preview-glb"), here it is about the way to the rendition.
    const blendSha = write(
      "ship.blend",
      Buffer.concat([Buffer.from("BLENDER-v400"), randomBytes(100)]),
    );
    const glbSha = write("ship-preview.glb", randomBytes(2000));

    const pushed = await run([
      "push",
      "ship.blend",
      "--new",
      "models",
      "--rendition",
      "preview-glb=ship-preview.glb",
      "--json",
    ]);
    expect(pushed.code).toBe(0);
    const asset = JSON.parse(pushed.stdout);
    expect(asset).toMatchObject({ ref: "models/ship", type: "model", currentVersion: 1 });

    const renditions = await t.api("GET", `/assets/${asset.id}/versions/1/renditions`);
    expect(renditions.body.items).toEqual([
      {
        kind: "preview-glb",
        sha256: glbSha,
        source: "uploaded",
        size: 2000,
        mime: "model/gltf-binary",
      },
    ]);
    const version = await t.api("GET", `/assets/${asset.id}/versions/1`);
    expect(version.body.files).toMatchObject([
      { path: "ship.blend", sha256: blendSha, role: "main", mime: "application/x-blender" },
    ]);

    // The same as a new version of an existing asset.
    const next = await run([
      "push",
      "ship.blend",
      "--asset",
      "models/ship",
      "--rendition",
      "preview-glb=ship-preview.glb",
      "--json",
    ]);
    expect(next.code).toBe(0);
    const second = await t.api("GET", `/assets/${asset.id}/versions/2/renditions`);
    expect(second.body.items).toMatchObject([{ kind: "preview-glb", sha256: glbSha }]);
  });

  test("push to a candidate set aborts with a hint and uploads nothing", async () => {
    await t.api("POST", "/projects", { name: "Drafts" });
    const created = await t.api("POST", "/projects/drafts/candidate-sets", { name: "Run 1" });
    expect(created.status).toBe(201);
    const set = created.body;
    const sha256 = write("candidate.bin", randomBytes(500));
    const blobsBefore = t.db.select().from(schema.blobs).all().length;

    const result = await run(["push", "candidate.bin", "--asset", set.ref]);
    expect(result.code).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain(`${set.ref} is a candidate set`);
    expect(result.stderr).toContain('"kiste set add"');
    // Nothing uploaded: no new blob, no candidate.
    expect(t.db.select().from(schema.blobs).all().length).toBe(blobsBefore);
    expect(
      t.db
        .select()
        .from(schema.blobs)
        .all()
        .some((b) => b.sha256 === sha256),
    ).toBe(false);
    expect((await t.api("GET", `/assets/${set.id}/versions`)).body.items).toEqual([]);
  });

  test("an agent sets review, but not approved: understandable message on 403", async () => {
    await t.api("POST", "/projects", { name: "Approval" });
    const bot = t.agent("status-bot");
    const { token } = t.token(bot.id, { scopes: ["read", "write"] });
    const agent = { KISTE_SERVER: baseUrl, KISTE_TOKEN: token };
    write("flag.bin", randomBytes(100));
    expect((await run(["push", "flag.bin", "--new", "approval"], agent)).code).toBe(0);

    const review = await run(
      ["status", "approval/flag", "review", "--reason", "please check"],
      agent,
    );
    expect(review.code).toBe(0);
    expect(review.stdout).toBe("Status of approval/flag version 1 is now review (please check).\n");

    const approved = await run(["status", "approval/flag", "approved"], agent);
    expect(approved.code).toBe(1);
    expect(approved.stderr).toBe(
      "kiste: Agents may only set the status draft or review, and not on a version a human approved or rejected. Approving or rejecting is up to a human; to change an approved or rejected version, upload a new one. (HTTP 403)\n",
    );
    const machine = await run(["status", "approval/flag", "rejected", "--json"], agent);
    expect(JSON.parse(machine.stdout).error.code).toBe("agent_status_forbidden");

    // The admin token (not an agent) may do it.
    const human = await run(["status", "approval/flag", "approved", "--reason", "good"]);
    expect(human.code).toBe(0);
    expect(human.stdout).toContain("is now approved");
    for (const output of [review, approved, machine, human]) {
      expect(output.stdout + output.stderr).not.toContain(token);
    }
  });

  test("the same --idempotency-key in a new run creates no second asset", async () => {
    await t.api("POST", "/projects", { name: "Twice" });
    write("once.bin", randomBytes(200));
    const args = ["push", "once.bin", "--new", "twice", "--idempotency-key", "run-0815", "--json"];
    const first = await run(args);
    const second = await run(args);
    expect(first.code).toBe(0);
    expect(second.code).toBe(0);
    expect(JSON.parse(second.stdout).id).toBe(JSON.parse(first.stdout).id);
    const listed = await t.api("GET", "/assets?project=twice");
    expect(listed.body.items.map((a: { ref: string }) => a.ref)).toEqual(["twice/once"]);

    // Without a key every run is a new operation (two uploads of the same file are allowed).
    const plain = ["push", "once.bin", "--new", "twice", "--json"];
    expect(JSON.parse((await run(plain)).stdout).ref).toBe("twice/once-2");
  });

  test("project create with an agent token for all projects → set create and push in it; the same key gives the same project, without a key slug_taken; a restricted token may not", async () => {
    const bot = t.agent("project-bot");
    const { token } = t.token(bot.id, { scopes: ["read", "write"] });
    const agent = { KISTE_SERVER: baseUrl, KISTE_TOKEN: token };
    const args = ["project", "create", "Outpost", "--idempotency-key", "project-0815", "--json"];
    const first = await run(args, agent);
    expect(first.code, first.stderr).toBe(0);
    const project = JSON.parse(first.stdout);
    expect(project).toMatchObject({ slug: "outpost", name: "Outpost", role: "editor" });
    const again = await run(args, agent);
    expect(again.code).toBe(0);
    expect(JSON.parse(again.stdout).id).toBe(project.id);

    const set = await run(["set", "create", "outpost", "Crater Run 1", "--json"], agent);
    expect(set.code, set.stderr).toBe(0);
    expect(JSON.parse(set.stdout).ref).toBe("outpost/crater-run-1");
    write("crater.bin", randomBytes(100));
    expect((await run(["push", "crater.bin", "--new", "outpost"], agent)).code).toBe(0);

    const taken = await run(["project", "create", "Outpost"], agent);
    expect(taken.code).toBe(1);
    expect(taken.stderr).toBe(
      "kiste: Project outpost (Outpost) already exists: the slug is taken, nothing was created. Work in it (e.g. kiste set create outpost <name>), or choose another name or --slug.\n",
    );
    // With --json the existing project is data in the error object, as with REST and MCP.
    const takenJson = await run(["project", "create", "Outpost", "--json"], agent);
    expect(takenJson.code).toBe(1);
    expect(JSON.parse(takenJson.stdout).error).toMatchObject({
      code: "slug_taken",
      serverCode: "slug_taken",
      details: { project: { id: project.id, slug: "outpost", name: "Outpost" } },
    });
    const projects = await t.api("GET", "/projects");
    expect(projects.body.items.filter((p: { name: string }) => p.name === "Outpost")).toHaveLength(
      1,
    );
    // The admin token gets, as the help says, a free slug with a number instead of slug_taken.
    const admin = await run(["project", "create", "Outpost", "--json"]);
    expect([admin.code, JSON.parse(admin.stdout).slug]).toEqual([0, "outpost-2"]);

    const restricted = t.token(bot.id, { projects: [project.id] });
    const denied = await run(["project", "create", "Other", "--json"], {
      KISTE_SERVER: baseUrl,
      KISTE_TOKEN: restricted.token,
    });
    expect(denied.code).toBe(1);
    expect(JSON.parse(denied.stdout).error).toMatchObject({
      code: "forbidden",
      serverCode: "token_not_allowed",
    });
    for (const output of [first, again, set, taken, takenJson, denied]) {
      expect(output.stdout + output.stderr).not.toContain(token);
      expect(output.stdout + output.stderr).not.toContain(restricted.token);
    }
  });

  test("project create --color (ADR 0029): the color is stored with the project, without one the server assigns one, an unknown value is a usage error", async () => {
    const bot = t.agent("color-bot");
    const { token } = t.token(bot.id, { scopes: ["read", "write"] });
    const agent = { KISTE_SERVER: baseUrl, KISTE_TOKEN: token };
    const projectCount = async () => (await t.api("GET", "/projects")).body.items.length;

    const chosen = await run(
      ["project", "create", "Colortest", "--color", "orchid", "--json"],
      agent,
    );
    expect(chosen.code, chosen.stderr).toBe(0);
    expect(JSON.parse(chosen.stdout)).toMatchObject({ slug: "colortest", color: "orchid" });
    expect((await t.api("GET", "/projects/colortest")).body.color).toBe("orchid");

    // Without `--color`, like every older CLI: the project is created, the server picks a color of the palette.
    const plain = await run(["project", "create", "Colorless", "--json"], agent);
    expect(plain.code, plain.stderr).toBe(0);
    expect(PROJECT_COLORS).toContain(JSON.parse(plain.stdout).color);

    const before = await projectCount();
    const unknown = await run(["project", "create", "Wrong", "--color", "pink"], agent);
    expect(unknown.code).toBe(2);
    expect(unknown.stderr).toContain(
      `--color must be one of ${PROJECT_COLORS.join(", ")}, not "pink".`,
    );
    expect(await projectCount()).toBe(before);
    for (const output of [chosen, plain, unknown]) {
      expect(output.stdout + output.stderr).not.toContain(token);
    }
  });

  test("raw set (ADR 0021): set create --raw → set add → push → set built → set favorite; no candidate is copied", async () => {
    const bot = t.agent("raw-bot");
    const { token } = t.token(bot.id, { scopes: ["read", "write"] });
    const agent = { KISTE_SERVER: baseUrl, KISTE_TOKEN: token };
    await t.api("POST", "/projects", { name: "Goblins" });

    const created = await run(["set", "create", "goblins", "Roar Run 1", "--raw", "--json"], agent);
    expect(created.code, created.stderr).toBe(0);
    expect(JSON.parse(created.stdout)).toMatchObject({ ref: "goblins/roar-run-1", raw: true });
    write("raw-1.bin", randomBytes(200));
    write("raw-2.bin", randomBytes(200));
    const added = await run(["set", "add", "goblins/roar-run-1", "raw-1.bin", "raw-2.bin"], agent);
    expect(added.code, added.stderr).toBe(0);

    // The agent builds the asset from #1 and uploads it; only once reported can #1 become the favorite.
    write("roar.bin", randomBytes(100));
    const sources = '{"sources": ["goblins/roar-run-1#1"]}';
    const pushed = await run(
      ["push", "roar.bin", "--new", "goblins", "--provenance", sources, "--json"],
      agent,
    );
    expect(pushed.code, pushed.stderr).toBe(0);
    const asset = JSON.parse(pushed.stdout);
    expect(asset).toMatchObject({ ref: "goblins/roar", currentVersion: 1 });
    const early = await run(["set", "favorite", "goblins/roar-run-1", "1"], agent);
    expect(early.code).toBe(1);
    expect(early.stderr).toContain("kiste set built <project/set> <number>");

    const built = await run(
      ["set", "built", "goblins/roar-run-1", "1", "--asset", "goblins/roar"],
      agent,
    );
    expect(built.code, built.stderr).toBe(0);
    expect(built.stdout).toContain(
      "Built: candidate #1 of goblins/roar-run-1 is goblins/roar version 1.\nNext, mark it as your favorite",
    );
    const favorite = await run(["set", "favorite", "goblins/roar-run-1", "1", "--json"], agent);
    expect(favorite.code, favorite.stderr).toBe(0);
    expect(JSON.parse(favorite.stdout)).toMatchObject({
      raw: true,
      favorite: 1,
      pick: 1,
      target: { ref: "goblins/roar", version: 1 },
    });
    // No copy: the target still has only the uploaded version.
    const versions = await t.api("GET", `/assets/${asset.id}/versions`);
    expect(versions.body.items).toHaveLength(1);

    const shown = await run(["show", "goblins/roar-run-1"], agent);
    expect(shown.stdout).toContain(
      "Raw:       yes, the agent builds the target's versions from the candidates (kiste set built)\nTarget:    goblins/roar, version 1 is the pick\n",
    );
    for (const output of [created, built, favorite, shown]) {
      expect(output.stdout + output.stderr).not.toContain(token);
    }
  });

  test("pull: a damaged blob in the store is detected, neither file nor temp file stays", async () => {
    await t.api("POST", "/projects", { name: "Damage" });
    const original = randomBytes(5000);
    const sha256 = write("intact.bin", original);
    expect((await run(["push", "intact.bin", "--new", "damage"])).code).toBe(0);
    // Same size, different content: the server serves what is on disk.
    writeFileSync(blobPath(sha256), randomBytes(5000));

    const target = await download();
    const result = await kiste(target.dir, ["pull", "damage/intact", "-o", "broken.bin"], {
      env: adminEnv(),
    });
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("does not match the SHA-256");
    expect(result.stderr).toContain("Nothing was saved");
    expect(readdirSync(target.dir).sort()).toEqual([".config", "kiste.mjs"]);
  });

  test("sync (ADR 0026): two repos with different names report for the same project, both lists stay; renaming moves the list without a gap", async () => {
    await t.api("POST", "/projects", { name: "Shared" });
    write("tone.bin", randomBytes(2000));
    expect((await run(["push", "tone.bin", "--new", "shared"])).code).toBe(0);

    const consumers = async () =>
      (
        (await t.api("GET", "/projects/shared/consumers")).body.items as {
          consumer: string;
          files: number;
        }[]
      ).map((c) => [c.consumer, c.files]);
    const repo = async (args: string[]) => {
      const dir = (await download()).dir;
      expect((await kiste(dir, ["init", ...args], { env: adminEnv() })).code).toBe(0);
      expect(
        (await kiste(dir, ["pull", "shared/tone", "-o", "tone.bin"], { env: adminEnv() })).code,
      ).toBe(0);
      return dir;
    };
    // The first name comes from the directory (random name, hence only read), the second from --name.
    const first = await repo([]);
    const second = await repo(["--name", "spiel-b"]);
    const firstName = JSON.parse(readFileSync(join(first, "kiste.json"), "utf8")).consumer;
    expect(firstName).toMatch(/^[a-z0-9-]{1,64}$/);

    for (const dir of [first, second]) {
      const synced = await kiste(dir, ["sync", "--json"], { env: adminEnv() });
      expect(synced.code, synced.stderr).toBe(0);
    }
    expect(await consumers()).toEqual(
      [
        [firstName, 1],
        ["spiel-b", 1],
      ].sort(),
    );

    // The second repo is renamed: the new name reports right away, only then does the old one disappear.
    const unconfirmed = await kiste(second, ["init", "--name", "spiel-c"], { env: adminEnv() });
    expect(unconfirmed.code).toBe(1);
    expect(unconfirmed.stderr).toContain("--yes");
    const renamed = await kiste(second, ["init", "--name", "spiel-c", "--yes"], {
      env: adminEnv(),
    });
    expect(renamed.code, renamed.stderr).toBe(0);
    expect(await consumers()).toEqual(
      [
        [firstName, 1],
        ["spiel-c", 1],
      ].sort(),
    );
    expect((await kiste(second, ["sync"], { env: adminEnv() })).code).toBe(0);
    expect(await consumers()).toEqual(
      [
        [firstName, 1],
        ["spiel-c", 1],
      ].sort(),
    );

    // A project that does not exist is skipped; the others are reported, the exit code is 1.
    const manifest = JSON.parse(readFileSync(join(second, "kiste.json"), "utf8"));
    writeFileSync(
      join(second, "kiste.json"),
      JSON.stringify({ ...manifest, projects: [...manifest.projects, "does-not-exist"] }),
    );
    const partial = await kiste(second, ["sync", "--yes", "--json"], { env: adminEnv() });
    expect(partial.code).toBe(1);
    expect(JSON.parse(partial.stdout)).toMatchObject({
      consumer: "spiel-c",
      skipped: ["does-not-exist"],
    });
    expect(await consumers()).toContainEqual(["spiel-c", 1]);
  });

  // The server allows any character in file paths except `\\`, `..` and empty parts, including ESC and line breaks.
  // What it returns must not control the terminal (centrally in `Output`, see ADR 0010).
  test("file paths with terminal control characters reach stdout and stderr only masked", async () => {
    await t.api("POST", "/projects", { name: "Terminal" });
    const esc = String.fromCharCode(0x1b);
    const evil = `x/${esc}[2J${esc}]0;pwned${String.fromCharCode(7)}\nkiste: forged.png`;
    const created = await t.api("POST", "/assets", {
      project: "terminal",
      name: "Trap",
      version: {
        files: [
          { path: "ok.bin", sha256: await t.upload("main"), role: "main" },
          { path: evil, sha256: await t.upload("extra"), role: "extra" },
        ],
      },
    });
    expect(created.status).toBe(201);
    const out = join(cli.dir, "trap-out");
    mkdirSync(out);

    const pulled = await run(["pull", "terminal/trap", "-o", join(out, "ok.bin")]);
    const shown = await run(["show", "terminal/trap"]);
    for (const result of [pulled, shown]) {
      expect(result.code).toBe(0);
      expect(result.stdout + result.stderr).not.toContain(esc);
      expect(result.stdout + result.stderr).not.toContain("\u0007");
    }
    expect(pulled.stderr).toContain("pull saves only the main file");
    expect(pulled.stderr.trimEnd().split("\n")).toHaveLength(1);
    // With --json the value stays as it is (JSON masks the characters itself).
    const machine = await run(["show", "terminal/trap", "--json"]);
    expect(machine.stdout).not.toContain(esc);
    expect(
      JSON.parse(machine.stdout).versions[0].files.map((f: { path: string }) => f.path),
    ).toEqual(["ok.bin", evil]);
  });

  // The state of started uploads (`state.ts`): `HOME` (Windows: `LOCALAPPDATA`) of the calls points to `cli.dir`.
  const stateFile = () => join(cli.dir, ".local", "state", "kiste", "uploads.json");

  // Above 50 MB the upload no longer goes in one PUT (the server rejects that with 413) but in tus chunks.
  // 300 s, because the file runs through server, disk and hash, and CI runners are slow.
  test("a file over 50 MB uploads resumably (tus) and comes back with the same hash", async () => {
    await t.api("POST", "/projects", { name: "Gross" });
    const big = randomBytes(DIRECT_UPLOAD_LIMIT + 1024 * 1024);
    const sha256 = write("gross.bin", big);

    const pushed = await run(["push", "gross.bin", "--new", "gross", "--json"]);
    expect(pushed.code).toBe(0);
    expect(JSON.parse(pushed.stdout)).toMatchObject({ ref: "gross/gross", currentVersion: 1 });
    const stored = await t.api("GET", `/assets/${JSON.parse(pushed.stdout).id}/versions/1`);
    expect(stored.body.files).toMatchObject([{ sha256, size: big.length }]);

    const target = await download();
    const pulled = await kiste(target.dir, ["pull", "gross/gross", "-o", "gross.bin", "--json"], {
      env: adminEnv(),
    });
    expect(pulled.code).toBe(0);
    expect(JSON.parse(pulled.stdout)).toMatchObject({ size: big.length, sha256 });
    expect(sha256Of(readFileSync(join(target.dir, "gross.bin")))).toBe(sha256);
    // Done: nothing of the started upload stays behind.
    expect(existsSync(stateFile())).toBe(false);
  }, 300_000);

  // The server holds back the response to the third chunk; the CLI waits that long, and Ctrl+C (a real SIGINT) hits
  // it there. The server then has exactly two chunks (16 MiB). 300 s as in the test before: 60 MiB through server and
  // disk on a slow CI runner, twice at that. On Windows no SIGINT arrives: `kill` ends the child process the hard
  // way.
  test.skipIf(!posix)(
    "Ctrl+C in the middle of uploading a large file: the same command again resumes instead of starting over",
    async () => {
      await t.api("POST", "/projects", { name: "Resume" });
      const MiB = 1024 * 1024;
      const big = randomBytes(DIRECT_UPLOAD_LIMIT + 10 * MiB);
      const sha256 = write("long.bin", big);
      const argv = ["push", "long.bin", "--new", "resume", "--json"];

      let held!: () => void;
      const reachedThird = new Promise<void>((resolve) => {
        held = resolve;
      });
      let release: (response: Response) => void = () => {};
      let patches = 0;
      interceptor = async (req) => {
        if (req.method !== "PATCH" || ++patches !== 3) return undefined;
        held();
        return new Promise<Response>((resolve) => {
          release = resolve;
        });
      };
      requestLog.length = 0;
      let first: Awaited<ReturnType<typeof run>>;
      try {
        first = await kiste(cli.dir, argv, {
          env: adminEnv(),
          onStart: (child) => void reachedThird.then(() => child.kill("SIGINT")),
        });
      } finally {
        interceptor = undefined;
        // The process is gone; the response goes nowhere, the chunk was never accepted.
        release(new Response(null, { status: 500 }));
      }
      expect(first.code).toBe(1);
      expect(JSON.parse(first.stdout).error.code).toBe("cancelled");
      expect(JSON.parse(readFileSync(stateFile(), "utf8")).uploads).toMatchObject([
        // The process knows its directory resolved (macOS: /private/var instead of /var).
        { path: join(realpathSync(cli.dir), "long.bin"), size: big.length },
      ]);
      expect(requestLog.filter((r) => r.method === "PATCH").map((r) => r.offset)).toEqual([
        "0",
        String(8 * MiB),
        String(16 * MiB),
      ]);

      requestLog.length = 0;
      const second = await run(argv);
      expect(second.code).toBe(0);
      expect(second.stderr).toBe("");
      const uploads = requestLog.filter(
        (r) => r.path === "/api/v1/uploads" || r.path.startsWith("/api/v1/uploads/"),
      );
      // No new upload (`POST /uploads`), no byte before 16 MiB again.
      expect(uploads.map((r) => r.method)).not.toContain("POST");
      expect(uploads[0]?.method).toBe("HEAD");
      // 60 MiB in chunks of 8 MiB: the server has the first two, the chunks from 16 MiB follow.
      expect(uploads.filter((r) => r.method === "PATCH").map((r) => r.offset)).toEqual(
        [16, 24, 32, 40, 48, 56].map((mib) => String(mib * MiB)),
      );
      const asset = JSON.parse(second.stdout);
      const stored = await t.api("GET", `/assets/${asset.id}/versions/1`);
      expect(stored.body.files).toMatchObject([{ sha256, size: big.length }]);
      expect(existsSync(stateFile())).toBe(false);
    },
    300_000,
  );

  // `process.once("SIGINT")` in the bundle: Ctrl+C aborts the running request instead of killing the process or hanging.
  // On Windows no SIGINT arrives (see above).
  test.skipIf(!posix)(
    'Ctrl+C aborts a request the server never answers: exit 1, "Cancelled"',
    async () => {
      const sockets = new Set<import("node:net").Socket>();
      let connected: () => void = () => {};
      const connection = new Promise<void>((resolve) => {
        connected = resolve;
      });
      const hanging = createServer((socket) => {
        sockets.add(socket);
        connected();
      });
      await new Promise<void>((resolve) => hanging.listen(0, "127.0.0.1", resolve));
      const { port } = hanging.address() as AddressInfo;
      try {
        write("hang.bin", "x");
        const result = await kiste(cli.dir, ["push", "hang.bin", "--asset", "a/b"], {
          env: {
            KISTE_SERVER: `http://127.0.0.1:${port}`,
            KISTE_TOKEN: "some-token-0123456789",
          },
          onStart: (child) => void connection.then(() => child.kill("SIGINT")),
        });
        expect(result.code).toBe(1);
        expect(result.stderr).toBe("kiste: Cancelled\n");
        expect(result.stdout).toBe("");
      } finally {
        for (const socket of sockets) socket.destroy();
        await new Promise((resolve) => hanging.close(resolve));
      }
    },
  );
});

// The feedback loop (F-62, F-64) via the command line against the real server, with the built bundle: the agent only
// works with `kiste`, the human (session) via the API. Every test starts many Node processes; 120 s instead of
// Vitest's 5 s because CI runners are slow.
describe("kiste.mjs: review and candidate commands", { timeout: 120_000 }, () => {
  let cli: Awaited<ReturnType<typeof download>>;
  beforeAll(async () => {
    cli = await download();
    await t.api("POST", "/projects", { name: "Review" });
  }, 60_000);

  /** Files next to `kiste.mjs` (the working directory of the calls), named on the command line. */
  const write = (name: string, data: Uint8Array | string) => {
    writeFileSync(join(cli.dir, name), data);
    return typeof data === "string" ? sha256Of(Buffer.from(data)) : sha256Of(data);
  };
  /** An agent with its own token: the actor of `kiste feedback`. */
  function agent(handle: string) {
    const bot = t.agent(handle);
    const { token } = t.token(bot.id);
    return {
      bot,
      token,
      run: (args: string[]) =>
        kiste(cli.dir, args, { env: { KISTE_SERVER: baseUrl, KISTE_TOKEN: token } }),
    };
  }
  /** Run `kiste … --json` and read the document; exit 0 and an empty stderr belong to it. */
  async function json(run: ReturnType<typeof agent>["run"], args: string[]) {
    const result = await run([...args, "--json"]);
    expect({
      code: result.code,
      stderr: result.stderr,
      stdout: result.stdout.slice(0, 300),
    }).toMatchObject({
      code: 0,
      stderr: "",
    });
    return JSON.parse(result.stdout);
  }

  test("create a set with 5 images → human: None fits → feedback shows it → promote --new → human comments → reply → push new version → comment --resolve → feedback empty", async () => {
    const bot = agent("review-bot");
    const robin = t.user("robin", { projects: { review: "editor" } });
    const outputs: string[] = [];
    const seen = async (args: string[]) => {
      const result = await bot.run(args);
      outputs.push(result.stdout, result.stderr);
      return result;
    };

    // 1. The set and five images, three with their own provenance from a JSONL file.
    const set = JSON.parse(
      (
        await seen([
          "set",
          "create",
          "review",
          "Run 1",
          "--provenance",
          '{"tool": "comfyui"}',
          "--json",
        ])
      ).stdout,
    );
    expect(set).toMatchObject({ ref: "review/run-1", kind: "candidate_set" });
    const names = [1, 2, 3, 4, 5].map((n) => `image-${n}.png`);
    for (const name of names) write(name, randomBytes(2000));
    write(
      "provenance.jsonl",
      [1, 2, 3]
        .map((n) =>
          JSON.stringify({ file: `./image-${n}.png`, seed: 100 + n, prompt: `Anchor ${n}` }),
        )
        .join("\n"),
    );
    const added = await seen([
      "set",
      "add",
      "review/run-1",
      ...names,
      "--provenance-from",
      "provenance.jsonl",
      "--json",
    ]);
    expect(added.code).toBe(0);
    const { items } = JSON.parse(added.stdout);
    expect(items.map((c: { number: number }) => c.number)).toEqual([1, 2, 3, 4, 5]);
    const stored = await t.api("GET", `/candidate-sets/${set.id}`);
    expect(stored.body.candidates).toHaveLength(5);
    expect(stored.body.candidates[1].provenance).toMatchObject({
      tool: "comfyui",
      seed: 102,
      prompt: "Anchor 2",
    });
    expect(stored.body.candidates[4].provenance).toMatchObject({ tool: "comfyui" });
    expect(stored.body.candidates[4].provenance.seed).toBeUndefined();

    // 2. The human decides "None fits", with reasons and a note.
    const decided = await robin.request("PUT", `/candidate-sets/${set.id}/decision`, {
      kind: "none",
      reasons: ["style"],
      note: "Too smooth",
    });
    expect(decided.status).toBe(200);

    // 3. The agent sees the decision (human-readable and as JSON), without markings …
    const review = await json(bot.run, ["feedback"]);
    expect(review.groups).toHaveLength(1);
    expect(review.groups[0]).toMatchObject({
      ref: "review/run-1",
      kind: "candidate_set",
      threads: [],
      decision: { kind: "none", reasons: ["style"], note: "Too smooth", by: { handle: "robin" } },
    });
    expect(review.groups[0]).not.toHaveProperty("marks");
    const human = await seen(["feedback"]);
    expect(human.stdout).toContain("review/run-1  Run 1  (candidate set)");
    expect(human.stdout).toMatch(/^ {2}Decision: none fits, by @robin, /m);
    expect(human.stdout).toContain("    Reasons: style\n    Note:\n      Too smooth\n");
    expect(human.stdout).not.toMatch(/MARK|favorite|Run decision/);
    expect(human.stdout).toMatch(/\nNext call: kiste feedback --since \d{4}-\d\d-\d\dT[\d:.]+Z\n$/);

    // 4. … and keeps two candidates as an asset of their own: numbers are mapped to IDs, the order of the command line
    // applies. Into an existing asset it no longer works (`--asset`, ADR 0020).
    const into = await seen(["set", "promote", "review/run-1", "4", "--asset", "review/run-1"]);
    expect([into.code, into.stdout]).toEqual([2, ""]);
    expect(into.stderr).toContain("set promote has no --asset any more");
    const promoted = JSON.parse(
      (await seen(["set", "promote", "review/run-1", "4", "2", "--new", "Anchor", "--json"]))
        .stdout,
    );
    expect(promoted.asset).toMatchObject({ ref: "review/anchor", currentVersion: 2 });
    expect(
      promoted.versions.map(
        (v: { provenance: { candidate: { number: number } } }) => v.provenance.candidate.number,
      ),
    ).toEqual([4, 2]);
    const again = await seen(["set", "promote", "review/run-1", "2", "--new", "Again", "--json"]);
    expect(again.code).toBe(1);
    expect(JSON.parse(again.stdout).error.message).toContain("Already kept");

    // 5. The human comments on the kept version 2.
    const root = await robin.request("POST", `/assets/${promoted.asset.id}/comments`, {
      body: "The rust is **too orange**",
      version: 2,
    });
    expect(root.status).toBe(201);

    // 6. `feedback --since` shows the comment once; keeping is no feedback, the decision was before.
    const pending = await json(bot.run, ["feedback", "--since", review.nextSince]);
    const anchor = pending.groups.find((g: { ref: string }) => g.ref === "review/anchor");
    expect(anchor.threads).toHaveLength(1);
    expect(anchor.threads[0]).toMatchObject({
      id: root.body.id,
      version: 2,
      reasons: ["own_version"],
    });
    expect(anchor.threads[0].comments[0].body).toBe("The rust is **too orange**");
    expect(pending.groups.map((g: { ref: string }) => g.ref)).toEqual(["review/anchor"]);
    const thread = await seen(["feedback", "--since", review.nextSince]);
    expect(thread.stdout).toContain(`Thread ${root.body.id}  v2  (yours)`);
    expect(thread.stdout).toContain("      The rust is **too orange**");

    // 7. The agent replies in the thread, pushes a new version and resolves the thread with it.
    const reply = await json(bot.run, ["comment", "--reply", root.body.id, "Getting darker"]);
    expect(reply).toMatchObject({
      parentId: root.body.id,
      version: 2,
      author: { handle: "review-bot" },
    });
    write("anchor-v3.png", randomBytes(3000));
    const pushed = await json(bot.run, ["push", "anchor-v3.png", "--asset", "review/anchor"]);
    expect(pushed.number).toBe(3);
    const resolved = await json(bot.run, ["comment", "--resolve", root.body.id, "--fixed-in", "3"]);
    expect(resolved).toMatchObject({ id: root.body.id, state: "resolved", resolvedInVersion: 3 });
    expect((await t.api("GET", `/comments/${root.body.id}`)).body).toMatchObject({
      state: "resolved",
      resolvedInVersion: 3,
    });

    // 8. Nothing open anymore: `feedback` since the last request is empty, and the thread is missing even without `--since`.
    const empty = await json(bot.run, ["feedback", "--since", pending.nextSince]);
    expect(empty.groups).toEqual([]);
    const all = await json(bot.run, ["feedback"]);
    expect(all.groups.find((g: { ref: string }) => g.ref === "review/anchor")).toBeUndefined();
    for (const output of outputs) expect(output).not.toContain(bot.token);
  });

  test("anchored comments: human sets a point in the image → feedback shows it with pixels → comment --at creates a thread → show names both; an option that does not fit the file ends with exit 2", async () => {
    const bot = agent("anchor-bot");
    const anna = t.user("anchor-anna", { projects: { review: "editor" } });
    // A real image of 64 × 48 pixels; the metadata job enters its size.
    write(
      "rust.png",
      readFileSync(new URL("../../../packages/core/test/fixtures/comfyui.png", import.meta.url)),
    );
    const pushed = await json(bot.run, ["push", "rust.png", "--new", "review"]);
    expect(pushed).toMatchObject({ ref: "review/rust", currentVersion: 1 });
    await t.drain();

    // 1. The human sets a point, the agent sees it with pixels (0.61 × 64 and 0.56 × 48, rounded).
    const pin = await anna.request("POST", `/assets/${pushed.id}/comments`, {
      body: "Rust too orange",
      anchor: { kind: "point", x: 0.61, y: 0.56 },
    });
    expect(pin.status).toBe(201);
    const seen = await bot.run(["feedback"]);
    expect(seen.code).toBe(0);
    expect(seen.stdout).toContain(`  Thread ${pin.body.id}  v1  (yours)`);
    expect(seen.stdout).toContain("    Location: x 0.61 · y 0.56 (px 39/27)\n");
    const machine = await json(bot.run, ["feedback"]);
    const group = machine.groups.find((g: { ref: string }) => g.ref === "review/rust");
    expect(group.threads[0]).toMatchObject({
      id: pin.body.id,
      anchor: { kind: "point", x: 0.61, y: 0.56 },
      anchorPx: { x: 39, y: 27 },
    });

    // 2. The agent anchors itself: normalized and in pixels (32 / 64 and 24 / 48).
    const normalized = await bot.run([
      "comment",
      "review/rust",
      "Rust too orange",
      "--at",
      "0.61,0.56",
    ]);
    expect(normalized.code).toBe(0);
    expect(normalized.stdout).toMatch(
      /^Commented on review\/rust v1 at x 0\.61 · y 0\.56 \(px 39\/27\) \(comment [\w-]+\)\.\n$/,
    );
    const pixels = await json(bot.run, ["comment", "review/rust", "Edge", "--at", "32px,24px"]);
    expect(pixels).toMatchObject({
      anchor: { kind: "point", x: 0.5, y: 0.5 },
      anchorPx: { x: 32, y: 24 },
    });
    const stored = await t.api("GET", `/comments/${pixels.id}`);
    expect(stored.body.anchor).toEqual({ kind: "point", x: 0.5, y: 0.5 });

    // 3. `show` names the anchored threads.
    const shown = await bot.run(["show", "review/rust"]);
    expect(shown.stdout).toContain("@ x 0.61 · y 0.56: Rust too orange");
    expect(shown.stdout).toContain("@ x 0.5 · y 0.5: Edge");

    // 4. A time does not fit an image: exit 2 and the hint what fits; nothing was created.
    const wrong = await bot.run(["comment", "review/rust", "x", "--at-time", "1-2"]);
    expect(wrong.code).toBe(2);
    expect(wrong.stderr).toBe(
      "kiste: --at-time marks a time range in audio or video, but review/rust v1 is an image (rust.png). Use --at <x>,<y>.\n",
    );
    const all = await t.api("GET", `/assets/${pushed.id}/comments`);
    expect(all.body.items).toHaveLength(3);

    // 5. A candidate is a version of its set: the number of --version names it, pixels apply to its image.
    const set = await json(bot.run, ["set", "create", "review", "Rust-Run"]);
    await json(bot.run, ["set", "add", set.ref, "rust.png"]);
    await t.drain();
    const candidate = await json(bot.run, [
      "comment",
      set.ref,
      "Here",
      "--version",
      "1",
      "--at",
      "16px,12px",
    ]);
    expect(candidate).toMatchObject({
      version: 1,
      anchor: { kind: "point", x: 0.25, y: 0.25 },
      anchorPx: { x: 16, y: 12 },
    });
    const sheet = await bot.run(["comment", set.ref, "There", "--at-line", "3", "--version", "1"]);
    expect(sheet.code).toBe(2);
    expect(sheet.stderr).toContain(`but ${set.ref} candidate #1 is an image (rust.png)`);
  });

  test("feedback --since <nextSince> shows a decision only once; a new one after it exactly once", async () => {
    const bot = agent("reviewer-bot");
    const robin = t.user("reviewer", { projects: { review: "editor" } });
    for (const name of ["s-1.png", "s-2.png", "s-3.png"]) write(name, randomBytes(500));
    const set = await json(bot.run, ["set", "create", "review", "Run 2"]);
    await json(bot.run, ["set", "add", set.ref, "s-1.png", "s-2.png", "s-3.png"]);
    const decide = (body: Record<string, unknown>) =>
      robin.request("PUT", `/candidate-sets/${set.id}/decision`, body);
    const kinds = (feedback: { groups: { decision: { kind: string } | null }[] }) =>
      feedback.groups.flatMap((g) => (g.decision ? [g.decision.kind] : []));

    expect((await decide({ kind: "none" })).status).toBe(200);
    const first = await json(bot.run, ["feedback"]);
    expect(kinds(first)).toEqual(["none"]);

    // The same time again: the decision already came, nothing comes.
    const second = await json(bot.run, ["feedback", "--since", first.nextSince]);
    expect(second.groups).toEqual([]);

    // The human takes #2 after all: the new decision replaces the old one and comes once.
    expect((await decide({ kind: "picked", number: 2, makeCurrent: true })).status).toBe(200);
    const third = await json(bot.run, ["feedback", "--since", second.nextSince]);
    expect(kinds(third)).toEqual(["picked"]);
    const fourth = await json(bot.run, ["feedback", "--since", third.nextSince]);
    expect(fourth.groups).toEqual([]);
  });

  test('decision: feedback shows "None fits" with reasons and note; set create --derived-from ends it, an invalid reference ends with exit 2 and names the valid numbers', async () => {
    const bot = agent("run-bot");
    const human = t.user("run-human", { projects: { review: "editor" } });
    for (const name of ["l-1.png", "l-2.png", "l-3.png"]) write(name, randomBytes(500));
    const set = await json(bot.run, ["set", "create", "review", "Run 7"]);
    await json(bot.run, ["set", "add", set.ref, "l-1.png", "l-2.png", "l-3.png"]);

    // The human decides on the run: None fits, with reasons and a note.
    const decided = await human.request("PUT", `/candidate-sets/${set.id}/decision`, {
      kind: "none",
      reasons: ["detail", "style"],
      note: "More like 1,\nless smooth",
    });
    expect(decided.status).toBe(200);

    const feedback = await bot.run(["feedback"]);
    expect(feedback.code).toBe(0);
    expect(feedback.stderr).toBe("");
    expect(feedback.stdout).toMatch(
      /^ {2}Decision: none fits, by @run-human, \d{4}-\d\d-\d\d \d\d:\d\d UTC$/m,
    );
    expect(feedback.stdout).toContain(
      "    Reasons: style, level of detail\n    Note:\n      More like 1,\n      less smooth\n",
    );
    expect(feedback.stdout).not.toContain("Run decision");
    // --json: the decision as the server returns it.
    const machine = await json(bot.run, ["feedback"]);
    const group = machine.groups.find((g: { ref: string }) => g.ref === set.ref);
    expect(group.decision).toEqual({
      kind: "none",
      pick: null,
      favorite: null,
      reasons: ["style", "detail"],
      note: "More like 1,\nless smooth",
      by: expect.objectContaining({ handle: "run-human" }),
      at: decided.body.decision.at,
    });
    expect(group).not.toHaveProperty("outcome");

    // A reference to a candidate that does not exist: exit 2, the message names the valid numbers, nothing is created.
    const sets = async () =>
      (await t.api("GET", "/projects/review/candidate-sets?limit=200")).body.items;
    const before = (await sets()).length;
    const wrong = await bot.run([
      "set",
      "create",
      "review",
      "Run 8",
      "--derived-from",
      `${set.ref}#99`,
    ]);
    expect(wrong.code).toBe(2);
    expect(wrong.stdout).toBe("");
    expect(wrong.stderr).toContain("there are 1 to 3");
    expect(wrong.stderr).not.toContain(bot.token);
    const badValue = await bot.run(["set", "create", "review", "Run 8", "--derived-from", set.ref]);
    expect(badValue.code).toBe(2);
    expect(await sets()).toHaveLength(before);
    expect((await json(bot.run, ["feedback"])).groups[0].decision).not.toBeNull();

    // The follow-up run names its origins: the output names the chain, and the item is gone.
    const follow = await bot.run([
      "set",
      "create",
      "review",
      "Run 8",
      "--derived-from",
      `${set.ref}#1,#3`,
    ]);
    expect(follow.code).toBe(0);
    expect(follow.stderr).toBe("");
    expect(follow.stdout).toContain(`Derived from: ${set.ref}#1,#3 (Run 7)\n`);
    const after = await bot.run(["feedback"]);
    expect(after.stdout).not.toContain(`${set.ref}  Run 7  (candidate set)`);
    expect(after.stdout).not.toContain("Decision:");
    expect(
      (await json(bot.run, ["feedback"])).groups.find((g: { ref: string }) => g.ref === set.ref),
    ).toBeUndefined();

    // show names the chain of the new set, also with --json.
    const shown = await bot.run(["show", "review/run-8"]);
    expect(shown.stdout).toContain(`Derived from: ${set.ref}#1,#3 (Run 7)\n`);
    const shownJson = await json(bot.run, ["show", "review/run-8"]);
    expect(shownJson.derivedFrom.map((d: { number: number }) => d.number)).toEqual([1, 3]);
    for (const output of [feedback, wrong, follow, after, shown]) {
      expect(output.stdout + output.stderr).not.toContain(bot.token);
    }
  });

  test("favorite (ADR 0020): set create --target → set favorite makes #2 the current version → human takes #3 → feedback names decision and thread → show shows target, favorite and pick", async () => {
    const bot = agent("favorite-bot");
    const human = t.user("favorite-human", { projects: { review: "editor" } });
    const first = await t.upload(randomBytes(400), "image/png");
    const anchor = (
      await t.api("POST", "/assets", {
        project: "review",
        name: "Buoy",
        version: { files: [{ path: "buoy.png", sha256: first, role: "main" }] },
      })
    ).body;
    for (const name of ["f-1.png", "f-2.png", "f-3.png"]) write(name, randomBytes(500));
    const created = await bot.run([
      "set",
      "create",
      "review",
      "Buoy, Run 1",
      "--target",
      "review/buoy",
    ]);
    expect(created.code, created.stderr).toBe(0);
    expect(created.stdout).toContain("Target: review/buoy\n");
    const set = await json(bot.run, ["show", "review/buoy-run-1"]);
    await json(bot.run, ["set", "add", "review/buoy-run-1", "f-1.png", "f-2.png", "f-3.png"]);

    const favorite = await bot.run(["set", "favorite", "review/buoy-run-1", "2"]);
    expect(favorite.code, favorite.stderr).toBe(0);
    expect(favorite.stdout).toContain("Favorite of review/buoy-run-1: candidate #2.\n");
    expect(favorite.stdout).toContain(
      "It is now review/buoy version 2, the current version (draft).\n",
    );
    expect(favorite.stdout).toContain("Keep working with: kiste pull review/buoy -o <path>\n");
    const buoy = (await t.api("GET", `/assets/${anchor.id}`)).body;
    expect(buoy).toMatchObject({ currentVersion: 2, status: "draft" });

    const decided = await human.request("PUT", `/candidate-sets/${set.asset.id}/decision`, {
      kind: "picked",
      number: 3,
      makeCurrent: true,
    });
    expect(decided.status, JSON.stringify(decided.body)).toBe(200);
    const feedback = await bot.run(["feedback"]);
    expect(feedback.code).toBe(0);
    expect(feedback.stdout).toMatch(
      /^ {2}Decision: picked #3 \(your favorite was #2\), by @favorite-human, \d{4}-\d\d-\d\d \d\d:\d\d UTC$/m,
    );
    expect(feedback.stdout).toContain("    Pick: review/buoy v3  ");
    // The thread is on candidate #3, in the set's group (ADR 0021), not on the target.
    expect(feedback.stdout).toMatch(/^ {2}Thread \S+ {2}candidate #3 {2}\(yours\) {2}open since /m);
    expect(feedback.stdout).toContain("      Picked: #3 instead of your favorite #2.\n");
    expect(feedback.stdout).not.toContain("review/buoy  Buoy  (asset");

    // After the decision: no favorite anymore (exit 1 with a hint), show names target, favorite and pick.
    const late = await bot.run(["set", "favorite", "review/buoy-run-1", "1"]);
    expect(late.code).toBe(1);
    expect(late.stderr).toContain("Create a follow-up set");
    const shown = await bot.run(["show", "review/buoy-run-1"]);
    expect(shown.stdout).toContain(
      "Target:    review/buoy, version 3 is the pick\nFavorite:  #2 (the agent's)\nPick:      #3\n",
    );
    for (const output of [created, favorite, feedback, late, shown]) {
      expect(output.stdout + output.stderr).not.toContain(bot.token);
    }
  });

  test("101 files are two batches; the same command with the same key creates nothing twice", async () => {
    const bot = agent("batch-bot");
    const set = await json(bot.run, ["set", "create", "review", "Run 3"]);
    const names = Array.from({ length: 101 }, (_, i) => `batch-${String(i).padStart(3, "0")}.png`);
    for (const [i, name] of names.entries())
      write(name, `Image ${i} ${randomBytes(8).toString("hex")}`);
    const argv = ["set", "add", set.ref, ...names, "--idempotency-key", "batch-run"];

    requestLog.length = 0;
    const first = await json(bot.run, argv);
    expect(first.items).toHaveLength(101);
    const posts = () =>
      requestLog.filter(
        (r) => r.method === "POST" && r.path === `/api/v1/candidate-sets/${set.id}/candidates`,
      );
    expect(posts()).toHaveLength(2);
    expect(
      (await t.api("GET", `/candidate-sets/${set.id}?limit=200`)).body.candidates,
    ).toHaveLength(101);

    // The command again, as if the response had been lost: the stored responses come.
    const second = await json(bot.run, argv);
    expect(second.items.map((c: { id: string }) => c.id)).toEqual(
      first.items.map((c: { id: string }) => c.id),
    );
    expect(
      (await t.api("GET", `/candidate-sets/${set.id}?limit=200`)).body.candidates,
    ).toHaveLength(101);
    expect(posts()).toHaveLength(4);
  });

  test("set add with renditions from --provenance-from: every candidate carries its preview-glb with the right hash", async () => {
    // A human who explicitly joins as editor: the roles apply (ADR 0016).
    const human = t.user("model-human", { projects: { review: "editor" } });
    const { token } = t.token(human.id);
    const run = (args: string[]) =>
      kiste(cli.dir, args, { env: { KISTE_SERVER: baseUrl, KISTE_TOKEN: token } });
    const set = await json(run, ["set", "create", "review", "Models 1"]);
    // The .blend contents are placeholders; as in the push test with --rendition, it is about the way to the rendition.
    const blends = ["boat-a.blend", "boat-b.blend", "boat-c.blend"];
    for (const name of blends)
      write(name, Buffer.concat([Buffer.from("BLENDER-v400"), randomBytes(100)]));
    const ownSha = write("boat-a.glb", randomBytes(2000));
    const sharedSha = write("boat-shared.glb", randomBytes(1500));
    writeFileSync(
      join(cli.dir, "models.jsonl"),
      [
        { file: "boat-a.blend", seed: 3, renditions: { "preview-glb": "boat-a.glb" } },
        { file: "boat-b.blend", renditions: { "preview-glb": "boat-shared.glb" } },
        { file: "boat-c.blend", renditions: { "preview-glb": "boat-shared.glb" } },
      ]
        .map((line) => JSON.stringify(line))
        .join("\n"),
    );

    requestLog.length = 0;
    const added = await json(run, [
      "set",
      "add",
      set.ref,
      ...blends,
      "--provenance-from",
      "models.jsonl",
    ]);
    expect(added.items).toHaveLength(3);
    // Two renditions (the shared one once) and three files.
    expect(requestLog.filter((r) => r.method === "PUT" && r.path === "/api/v1/blobs")).toHaveLength(
      5,
    );

    const expected = [ownSha, sharedSha, sharedSha];
    for (const [i, candidate] of (added.items as { number: number }[]).entries()) {
      const renditions = await t.api(
        "GET",
        `/assets/${set.id}/versions/${candidate.number}/renditions`,
      );
      expect(renditions.body.items).toMatchObject([
        { kind: "preview-glb", sha256: expected[i], source: "uploaded", mime: "model/gltf-binary" },
      ]);
    }
    // `renditions` is not part of the provenance.
    const first = await t.api("GET", `/assets/${set.id}/versions/${added.items[0].number}`);
    expect(first.body.provenance).toEqual({ seed: 3 });
  });

  test("set create: the same --idempotency-key in a new run returns the same set, without a key a second one is created", async () => {
    const bot = agent("create-bot");
    const argv = ["set", "create", "review", "Run 6", "--idempotency-key", "create-1"];
    const first = await json(bot.run, argv);
    const again = await json(bot.run, argv);
    expect(again.id).toBe(first.id);
    expect(first.ref).toBe("review/run-6");
    const sets = () => t.api("GET", "/projects/review/candidate-sets?limit=200");
    expect(
      (await sets()).body.items.filter((s: { slug: string }) => s.slug.startsWith("run-6")),
    ).toHaveLength(1);

    // The new run with another name but the same key is an error, not a second set.
    const reused = await bot.run([
      "set",
      "create",
      "review",
      "Another name",
      "--idempotency-key",
      "create-1",
    ]);
    expect(reused.code).toBe(1);
    expect(reused.stderr).toContain(
      "This idempotency key was already used for a different request",
    );

    const second = await json(bot.run, ["set", "create", "review", "Run 6"]);
    expect(second.ref).toBe("review/run-6-2");
    expect(reused.stdout + reused.stderr).not.toContain(bot.token);
  });

  test("a set is not an asset and vice versa: push and set add reject it, nothing is uploaded", async () => {
    const bot = agent("border-bot");
    write("border.png", randomBytes(300));
    const set = await json(bot.run, ["set", "create", "review", "Run 4"]);
    const asset = await json(bot.run, [
      "push",
      "border.png",
      "--new",
      "review",
      "--name",
      "Border",
    ]);
    const blobsBefore = t.db.select().from(schema.blobs).all().length;
    write("new.png", randomBytes(300));

    const toSet = await bot.run(["push", "new.png", "--asset", set.ref]);
    expect(toSet.code).toBe(1);
    expect(toSet.stderr).toContain('"kiste set add"');
    const toAsset = await bot.run(["set", "add", asset.ref, "new.png"]);
    expect(toAsset.code).toBe(1);
    expect(toAsset.stderr).toContain('"kiste push"');
    const promote = await bot.run(["set", "promote", asset.ref, "1", "--new", "x"]);
    expect(promote.code).toBe(1);
    expect(promote.stderr).toContain('"kiste push"');
    expect(t.db.select().from(schema.blobs).all().length).toBe(blobsBefore);
    for (const output of [toSet, toAsset, promote]) {
      expect(output.stdout + output.stderr).not.toContain(bot.token);
    }
  });

  test("the admin token has no feedback: exit 1 with the server's message; unknown number on promote: exit 2", async () => {
    const admin = (args: string[]) => kiste(cli.dir, args, { env: adminEnv() });
    const feedback = await admin(["feedback", "--json"]);
    expect(feedback.code).toBe(1);
    expect(JSON.parse(feedback.stdout).error.code).toBe("forbidden");

    const set = JSON.parse((await admin(["set", "create", "review", "Run 5", "--json"])).stdout);
    write("e-1.png", randomBytes(100));
    expect((await admin(["set", "add", set.ref, "e-1.png"])).code).toBe(0);
    const unknown = await admin(["set", "promote", set.ref, "1", "7", "--new", "Nothing"]);
    expect(unknown.code).toBe(2);
    expect(unknown.stderr).toContain(`${set.ref} has no candidate 7. Nothing was kept.`);
    // A 64-bit seed as a number would be rounded by JSON: the CLI rejects it before anything is uploaded.
    write("u-1.png", randomBytes(50));
    write("u-1.jsonl", '{"file": "u-1.png", "seed": 18446744073709551615}');
    const rounded = await admin([
      "set",
      "add",
      set.ref,
      "u-1.png",
      "--provenance-from",
      "u-1.jsonl",
    ]);
    expect(rounded.code).toBe(2);
    expect(rounded.stderr).toContain(
      'Write such numbers, e.g. a seed, as strings: "seed": "18446744073709551615".',
    );
    // Nothing is kept: candidate 1 can still be kept.
    expect((await admin(["set", "promote", set.ref, "1", "--new", "One"])).code).toBe(0);
    for (const output of [feedback, unknown]) {
      expect(output.stdout + output.stderr).not.toContain(TEST_TOKEN);
    }
  });
});
