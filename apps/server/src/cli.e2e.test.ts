// Die CLI als Ganzes, wie ein Benutzer sie bekommt: mit Vite bauen, von einem echten Server herunterladen
// (`GET /cli/kiste.mjs`) und in einem leeren Verzeichnis mit `node kiste.mjs …` ausführen, ohne Repo und ohne npm.
// Das Bundle entsteht hier selbst (in einem Temp-Verzeichnis, `packages/cli/dist` bleibt unberührt), damit `pnpm test`
// ohne vorheriges `pnpm build` auskommt und der Test den Bau mitprüft.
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
import { DIRECT_UPLOAD_LIMIT } from "@kiste/api";
import { PROJECT_COLORS } from "@kiste/core";
import { schema } from "@kiste/core/db";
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
 * Baut die CLI nach `outDir`. Der Bau und jeder Start von Node brauchen auf dem langsamen CI-Runner (NAS) mehrere
 * Sekunden; deshalb die großzügigen Zeitlimits weiter unten.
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

/** Jede Anfrage an den Server, damit Tests sehen, was die CLI gesendet hat (`offset`: `Upload-Offset` bei tus). */
const requestLog: { method: string; path: string; offset: string | null }[] = [];
/** Greift in eine Anfrage ein: Eine Antwort ersetzt die des Servers, `undefined` lässt sie durch. */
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

/** Ein leeres Verzeichnis mit dem frisch vom Server geladenen `kiste.mjs`, dazu ein leeres Konfigurationsverzeichnis. */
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
 * `node kiste.mjs <args>` in `dir`. Asynchron, denn der Server läuft in diesem Prozess. Die Umgebung ist leer bis auf
 * das Nötigste, damit weder KISTE_* noch das Home des Entwicklers hineinwirken.
 */
function kiste(
  dir: string,
  args: string[],
  options: {
    env?: Record<string, string>;
    stdin?: string;
    config?: string;
    /** Bekommt den Kindprozess gleich nach dem Start, etwa um ihm ein Signal zu schicken. */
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
        // Unter Windows dieselben Orte: Home, Anmeldung und Upload-Stand. Ohne sie nähme `os.homedir()` das echte Profil
        // des Entwicklers, und `login` schriebe in dessen `%APPDATA%`. Ohne `SystemRoot` scheitern dort Teile von Node.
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

// Jeder Test startet mindestens einen Node-Prozess; 60 s statt der 5 s von Vitest, weil der CI-Runner langsam ist.
describe("kiste.mjs, vom Server geladen", { timeout: 60_000 }, () => {
  test("läuft mit `node kiste.mjs whoami` in einem leeren Verzeichnis", async () => {
    const { dir, res } = await download();
    expect(res.headers.get("content-type")).toBe("text/javascript; charset=utf-8");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("cache-control")).toBe("no-cache");
    expect(res.headers.get("content-length")).toBe(String(statSync(join(dir, "kiste.mjs")).size));
    expect(readFileSync(join(dir, "kiste.mjs"), "utf8").split("\n")[0]).toBe("#!/usr/bin/env node");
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
    // Die CLI schreibt nichts neben sich: weder Konfiguration noch Zwischendateien.
    expect(readdirSync(dir).sort()).toEqual([".config", "kiste.mjs"]);
    expect(readdirSync(join(dir, ".config"))).toEqual([]);
  });

  test("login mit einem Agenten-Token: Datei 0600, danach whoami ohne Umgebungsvariablen", async () => {
    const bot = t.agent("cli-bot");
    const { token } = t.token(bot.id, { scopes: ["read"], name: "cli-test" });
    const { dir, config } = await download();

    const login = await kiste(dir, ["login", baseUrl], { stdin: `${token}\n` });
    expect(login.code).toBe(0);
    expect(login.stdout).toContain(`Logged in to ${baseUrl}`);
    expect(login.stdout).toContain("@cli-bot");

    const file = join(config, "kiste", "config.json");
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ server: baseUrl, token });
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

  test("Fehler: Exit-Codes und JSON, das Token steht nie in der Ausgabe", async () => {
    const { dir } = await download();
    const bot = t.agent("cli-bot-2");
    const { token } = t.token(bot.id);

    // Server nicht erreichbar: ein Port, an dem niemand lauscht.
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

    // Der Server lehnt das Token ab.
    const rejected = await kiste(dir, ["whoami", "--json"], {
      env: { KISTE_SERVER: baseUrl, KISTE_TOKEN: `${token}-falsch` },
    });
    expect(rejected.code).toBe(1);
    expect(JSON.parse(rejected.stdout).error).toMatchObject({ code: "unauthorized" });

    // Falsche Benutzung, mit und ohne --json, mit gesetztem Token.
    const wrong = await kiste(dir, ["gibt-es-nicht"], {
      env: { ...adminEnv(), KISTE_TOKEN: token },
    });
    expect(wrong.code).toBe(2);
    expect(wrong.stdout).toBe("");
    expect(wrong.stderr).toContain('Unknown command "gibt-es-nicht"');
    const wrongJson = await kiste(dir, ["whoami", "--json", "--nope"], {
      env: { ...adminEnv(), KISTE_TOKEN: token },
    });
    expect(wrongJson.code).toBe(2);
    expect(JSON.parse(wrongJson.stdout).error.code).toBe("usage");

    // Nicht angemeldet.
    const anonymous = await kiste(dir, ["whoami"], { env: { KISTE_SERVER: baseUrl } });
    expect(anonymous.code).toBe(1);

    for (const output of [unreachable, rejected, wrong, wrongJson, anonymous]) {
      expect(output.stdout + output.stderr).not.toContain(token);
      expect(output.stdout + output.stderr).not.toContain(TEST_TOKEN);
    }
  });

  test("--version: gleiche Version wie der Server, keine Warnung", async () => {
    const { dir } = await download();
    const same = await kiste(dir, ["--version"], { env: { KISTE_SERVER: baseUrl } });
    expect(same.code).toBe(0);
    // Die Version der CLI steht beim Bau fest im Bundle (`define`), die des Servers kommt aus `/health`.
    expect(same.stdout).toBe(`kiste ${cliPkg.version}\nserver ${pkg.version} (${baseUrl})\n`);
    expect(same.stderr).toBe("");
    expect(existsSync(join(dir, ".config", "kiste"))).toBe(false);
  });
});

const sha256Of = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

/** Der Pfad der Datei im Blob-Speicher des Testservers (`<data>/blobs/ab/cd/<sha256>`). */
const blobPath = (sha256: string) =>
  join(t.dataDir, "blobs", sha256.slice(0, 2), sha256.slice(2, 4), sha256);

// Die Asset-Befehle (F-62) gegen den echten Server, mit dem gebauten Bundle in einem leeren Verzeichnis. Jeder Test startet
// mehrere Node-Prozesse und lädt echte Dateien hoch; 120 s statt der 5 s von Vitest, weil der CI-Runner (NAS) langsam ist.
describe("kiste.mjs: Asset-Befehle", { timeout: 120_000 }, () => {
  let cli: Awaited<ReturnType<typeof download>>;
  beforeAll(async () => {
    cli = await download();
  }, 60_000);

  /** Dateien neben `kiste.mjs` (das Arbeitsverzeichnis der Aufrufe). */
  const write = (name: string, data: Uint8Array | string) => {
    writeFileSync(join(cli.dir, name), data);
    return typeof data === "string" ? sha256Of(Buffer.from(data)) : sha256Of(data);
  };
  const run = (args: string[], env: Record<string, string> = adminEnv()) =>
    kiste(cli.dir, args, { env });

  test("push → search → show → pull: die geholte Datei hat denselben Hash wie die hochgeladene", async () => {
    await t.api("POST", "/projects", { name: "Flow" });
    const original = randomBytes(300_000);
    const sha256 = write("anker.bin", original);

    const pushed = await run([
      "push",
      "anker.bin",
      "--new",
      "flow",
      "--note",
      "erste Fassung",
      "--provenance",
      '{"prompt": "ein blauer Anker"}',
      "--json",
    ]);
    expect(pushed.code).toBe(0);
    expect(pushed.stderr).toBe("");
    expect(JSON.parse(pushed.stdout)).toMatchObject({
      ref: "flow/anker",
      name: "anker",
      currentVersion: 1,
    });

    // Gefunden über den Prompt der Version, in beiden Ausgabeformen.
    const found = await run(["search", "blauer", "--project", "flow", "--json"]);
    expect(JSON.parse(found.stdout).items.map((hit: { ref: string }) => hit.ref)).toEqual([
      "flow/anker",
    ]);
    const table = await run(["search", "blauer"]);
    expect(table.code).toBe(0);
    expect(table.stdout).toMatch(/^REF\s+TYPE\s+STATUS\s+VERSION\s+COMMENTS\s+TAGS\s+NAME\n/);
    expect(table.stdout).toMatch(/flow\/anker\s+other\s+draft\s+v1\s+0\s+anker\n$/);

    const shown = await run(["show", "flow/anker", "--json"]);
    expect(shown.code).toBe(0);
    const { asset, versions, comments } = JSON.parse(shown.stdout);
    expect(asset).toMatchObject({ ref: "flow/anker", status: "draft", currentVersion: 1 });
    expect(versions).toHaveLength(1);
    expect(versions[0]).toMatchObject({
      number: 1,
      note: "erste Fassung",
      provenance: { prompt: "ein blauer Anker" },
      files: [{ path: "anker.bin", sha256, size: original.length, role: "main" }],
    });
    expect(comments).toEqual([]);
    expect((await run(["show", "flow/anker"])).stdout).toContain("v1*      draft");

    // Holen in ein anderes, leeres Verzeichnis: der Name der Datei kommt von der Version.
    const other = await download();
    const pulled = await kiste(other.dir, ["pull", "flow/anker", "--json"], { env: adminEnv() });
    expect(pulled.code).toBe(0);
    const out = join(other.dir, "anker.bin");
    expect(JSON.parse(pulled.stdout)).toMatchObject({
      ref: "flow/anker",
      version: 1,
      file: "anker.bin",
      size: original.length,
      sha256,
    });
    expect(sha256Of(readFileSync(out))).toBe(sha256);
    // Keine Temp-Datei bleibt neben ihr liegen.
    expect(readdirSync(other.dir).sort()).toEqual([".config", "anker.bin", "kiste.mjs"]);

    // Eine zweite Version; die erste bleibt unter --version abrufbar, und ohne --force wird nichts überschrieben.
    write("anker.bin", randomBytes(1000));
    const second = await run(["push", "anker.bin", "--asset", "flow/anker", "--json"]);
    expect(second.code).toBe(0);
    expect(JSON.parse(second.stdout)).toMatchObject({ number: 2, status: "draft" });
    const again = await kiste(other.dir, ["pull", "flow/anker"], { env: adminEnv() });
    expect(again.code).toBe(1);
    expect(again.stderr).toContain("already exists");
    expect(sha256Of(readFileSync(out))).toBe(sha256);
    const first = await kiste(other.dir, ["pull", "flow/anker", "--version", "1", "--force"], {
      env: adminEnv(),
    });
    expect(first.code).toBe(0);
    expect(sha256Of(readFileSync(out))).toBe(sha256);
    for (const output of [pushed, found, table, shown, pulled, second, again, first]) {
      expect(output.stdout + output.stderr).not.toContain(TEST_TOKEN);
    }
  });

  test("Auffindbarkeit: push --new mit Beschreibung und Tags → update --untag → search --any --sort approved nennt das freigegebene Asset zuerst", async () => {
    await t.api("POST", "/projects", { name: "Klang" });
    write("weite.mp3", "Weite");
    write("nebel.mp3", "Nebel");
    write("sturm.mp3", "Sturm");

    const pushed = await run([
      "push",
      "weite.mp3",
      "--new",
      "klang",
      "--description",
      "Ruhige Hintergrundmusik für das Weltraum-Level",
      "--tag",
      "musik",
      "--tag",
      "Stil/Ruhig",
      "--tag",
      "schiff",
      "--json",
    ]);
    expect(pushed.code).toBe(0);
    expect(JSON.parse(pushed.stdout)).toMatchObject({
      ref: "klang/weite",
      type: "audio",
      description: "Ruhige Hintergrundmusik für das Weltraum-Level",
      tags: ["musik", "schiff", "stil/ruhig"],
    });
    expect(
      (
        await run([
          "push",
          "nebel.mp3",
          "--new",
          "klang",
          "--description",
          "Ruhig und weit",
          "--tag",
          "musik",
        ])
      ).code,
    ).toBe(0);
    expect(
      (
        await run([
          "push",
          "sturm.mp3",
          "--new",
          "klang",
          "--description",
          "Laut",
          "--tag",
          "musik",
        ])
      ).code,
    ).toBe(0);
    expect((await run(["status", "klang/nebel", "approved"])).code).toBe(0);

    // `--untag` nimmt genau diesen Tag weg, auch in anderer Schreibweise; die anderen bleiben.
    const untagged = await run(["update", "klang/weite", "--untag", "SCHIFF"]);
    expect(untagged.code).toBe(0);
    expect(untagged.stdout).toContain("Tags: musik, stil/ruhig\n");
    const shown = await run(["show", "klang/weite", "--json"]);
    expect(JSON.parse(shown.stdout).asset.tags).toEqual(["musik", "stil/ruhig"]);

    // Nach Bedarf: Weite trifft beide Wörter, Nebel eines; Nebel ist aber freigegeben und steht vorn.
    const found = await run([
      "search",
      "ruhig weltraum",
      "--type",
      "audio",
      "--any",
      "--sort",
      "approved",
    ]);
    expect(found.code).toBe(0);
    const rows = found.stdout.split("\n");
    expect(rows[0]).toMatch(/^REF\s+TYPE\s+STATUS\s+VERSION\s+COMMENTS\s+TAGS\s+NAME$/);
    expect(rows[1]).toMatch(/^klang\/nebel\s+audio\s+approved\s+v1\s+0\s+musik\s+nebel$/);
    expect(rows[2]).toBe("  Ruhig und weit");
    expect(rows[3]).toMatch(/^klang\/weite\s+audio\s+draft\s+v1\s+0\s+musik,stil\/ruhig\s+weite$/);
    expect(rows[4]).toBe("  Ruhige Hintergrundmusik für das Weltraum-Level");
    // Sturm trifft kein Wort und fehlt; ohne --any müssten beide Wörter vorkommen.
    expect(rows).toHaveLength(6);
    const all = await run(["search", "ruhig weltraum", "--type", "audio", "--json"]);
    expect(JSON.parse(all.stdout).items.map((hit: { ref: string }) => hit.ref)).toEqual([
      "klang/weite",
    ]);

    // Tags und Beschreibung stehen in der --json-Ausgabe der Suche.
    const json = await run(["search", "weltraum", "--any", "--sort", "approved", "--json"]);
    expect(JSON.parse(json.stdout).items[0]).toMatchObject({
      ref: "klang/weite",
      description: "Ruhige Hintergrundmusik für das Weltraum-Level",
      tags: ["musik", "stil/ruhig"],
    });

    // Ungültig: Exit 2, und nichts wird angelegt.
    const bad = await run([
      "push",
      "sturm.mp3",
      "--new",
      "klang",
      "--name",
      "Kaputt",
      "--tag",
      "kaputt?",
    ]);
    expect(bad.code).toBe(2);
    expect(bad.stderr).toContain('--tag: "kaputt?" is not a valid tag');
    expect((await t.api("GET", "/assets?project=klang")).body.items).toHaveLength(3);
    for (const output of [pushed, untagged, shown, found, all, json, bad]) {
      expect(output.stdout + output.stderr).not.toContain(TEST_TOKEN);
    }
  });

  test(".blend mit --rendition preview-glb=…: die Version trägt die Rendition mit dem richtigen Hash", async () => {
    await t.api("POST", "/projects", { name: "Modelle" });
    // Der Inhalt ist nur ein Platzhalter; niemand liest ihn. Die Anzeige im 3D-Viewer prüft der E2E-Test der Web-App
    // („a .blend main file shows its uploaded preview-glb“), hier geht es um den Weg bis zur Rendition.
    const blendSha = write(
      "schiff.blend",
      Buffer.concat([Buffer.from("BLENDER-v400"), randomBytes(100)]),
    );
    const glbSha = write("schiff-vorschau.glb", randomBytes(2000));

    const pushed = await run([
      "push",
      "schiff.blend",
      "--new",
      "modelle",
      "--rendition",
      "preview-glb=schiff-vorschau.glb",
      "--json",
    ]);
    expect(pushed.code).toBe(0);
    const asset = JSON.parse(pushed.stdout);
    expect(asset).toMatchObject({ ref: "modelle/schiff", type: "model", currentVersion: 1 });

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
      { path: "schiff.blend", sha256: blendSha, role: "main", mime: "application/x-blender" },
    ]);

    // Dasselbe als neue Version eines bestehenden Assets.
    const next = await run([
      "push",
      "schiff.blend",
      "--asset",
      "modelle/schiff",
      "--rendition",
      "preview-glb=schiff-vorschau.glb",
      "--json",
    ]);
    expect(next.code).toBe(0);
    const second = await t.api("GET", `/assets/${asset.id}/versions/2/renditions`);
    expect(second.body.items).toMatchObject([{ kind: "preview-glb", sha256: glbSha }]);
  });

  test("push auf ein Kandidaten-Set bricht mit Hinweis ab und lädt nichts hoch", async () => {
    await t.api("POST", "/projects", { name: "Entwürfe" });
    const created = await t.api("POST", "/projects/entwuerfe/candidate-sets", { name: "Lauf 1" });
    expect(created.status).toBe(201);
    const set = created.body;
    const sha256 = write("kandidat.bin", randomBytes(500));
    const blobsBefore = t.db.select().from(schema.blobs).all().length;

    const result = await run(["push", "kandidat.bin", "--asset", set.ref]);
    expect(result.code).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain(`${set.ref} is a candidate set`);
    expect(result.stderr).toContain('"kiste set add"');
    // Nichts hochgeladen: kein neuer Blob, kein Kandidat.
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

  test("ein Agent setzt review, aber nicht approved: verständliche Meldung bei 403", async () => {
    await t.api("POST", "/projects", { name: "Freigabe" });
    const bot = t.agent("status-bot");
    const { token } = t.token(bot.id, { scopes: ["read", "write"] });
    const agent = { KISTE_SERVER: baseUrl, KISTE_TOKEN: token };
    write("fahne.bin", randomBytes(100));
    expect((await run(["push", "fahne.bin", "--new", "freigabe"], agent)).code).toBe(0);

    const review = await run(
      ["status", "freigabe/fahne", "review", "--reason", "bitte prüfen"],
      agent,
    );
    expect(review.code).toBe(0);
    expect(review.stdout).toBe(
      "Status of freigabe/fahne version 1 is now review (bitte prüfen).\n",
    );

    const approved = await run(["status", "freigabe/fahne", "approved"], agent);
    expect(approved.code).toBe(1);
    expect(approved.stderr).toBe(
      "kiste: Agents may only set the status draft or review, and not on a version a human approved or rejected. Approving or rejecting is up to a human; to change an approved or rejected version, upload a new one. (HTTP 403)\n",
    );
    const machine = await run(["status", "freigabe/fahne", "rejected", "--json"], agent);
    expect(JSON.parse(machine.stdout).error.code).toBe("agent_status_forbidden");

    // Der Admin-Token (kein Agent) darf es.
    const human = await run(["status", "freigabe/fahne", "approved", "--reason", "gut"]);
    expect(human.code).toBe(0);
    expect(human.stdout).toContain("is now approved");
    for (const output of [review, approved, machine, human]) {
      expect(output.stdout + output.stderr).not.toContain(token);
    }
  });

  test("derselbe --idempotency-key in einem neuen Lauf legt kein zweites Asset an", async () => {
    await t.api("POST", "/projects", { name: "Doppelt" });
    write("einmal.bin", randomBytes(200));
    const args = [
      "push",
      "einmal.bin",
      "--new",
      "doppelt",
      "--idempotency-key",
      "lauf-0815",
      "--json",
    ];
    const first = await run(args);
    const second = await run(args);
    expect(first.code).toBe(0);
    expect(second.code).toBe(0);
    expect(JSON.parse(second.stdout).id).toBe(JSON.parse(first.stdout).id);
    const listed = await t.api("GET", "/assets?project=doppelt");
    expect(listed.body.items.map((a: { ref: string }) => a.ref)).toEqual(["doppelt/einmal"]);

    // Ohne Schlüssel ist jeder Lauf ein neuer Vorgang (zwei Uploads derselben Datei sind erlaubt).
    const plain = ["push", "einmal.bin", "--new", "doppelt", "--json"];
    expect(JSON.parse((await run(plain)).stdout).ref).toBe("doppelt/einmal-2");
  });

  test("project create mit einem Agenten-Token für alle Projekte → set create und push darin; derselbe Schlüssel gibt dasselbe Projekt, ohne Schlüssel slug_taken; ein beschränktes Token darf nicht", async () => {
    const bot = t.agent("projekt-bot");
    const { token } = t.token(bot.id, { scopes: ["read", "write"] });
    const agent = { KISTE_SERVER: baseUrl, KISTE_TOKEN: token };
    const args = ["project", "create", "Mondbasis", "--idempotency-key", "projekt-0815", "--json"];
    const first = await run(args, agent);
    expect(first.code, first.stderr).toBe(0);
    const project = JSON.parse(first.stdout);
    expect(project).toMatchObject({ slug: "mondbasis", name: "Mondbasis", role: "editor" });
    const again = await run(args, agent);
    expect(again.code).toBe(0);
    expect(JSON.parse(again.stdout).id).toBe(project.id);

    const set = await run(["set", "create", "mondbasis", "Krater Lauf 1", "--json"], agent);
    expect(set.code, set.stderr).toBe(0);
    expect(JSON.parse(set.stdout).ref).toBe("mondbasis/krater-lauf-1");
    write("krater.bin", randomBytes(100));
    expect((await run(["push", "krater.bin", "--new", "mondbasis"], agent)).code).toBe(0);

    const taken = await run(["project", "create", "Mondbasis"], agent);
    expect(taken.code).toBe(1);
    expect(taken.stderr).toBe(
      "kiste: Project mondbasis (Mondbasis) already exists: the slug is taken, nothing was created. Work in it (e.g. kiste set create mondbasis <name>), or choose another name or --slug.\n",
    );
    // Mit --json steht das vorhandene Projekt als Daten im Fehlerobjekt, wie bei REST und MCP.
    const takenJson = await run(["project", "create", "Mondbasis", "--json"], agent);
    expect(takenJson.code).toBe(1);
    expect(JSON.parse(takenJson.stdout).error).toMatchObject({
      code: "slug_taken",
      serverCode: "slug_taken",
      details: { project: { id: project.id, slug: "mondbasis", name: "Mondbasis" } },
    });
    const projects = await t.api("GET", "/projects");
    expect(
      projects.body.items.filter((p: { name: string }) => p.name === "Mondbasis"),
    ).toHaveLength(1);
    // Das Admin-Token bekommt, wie die Hilfe sagt, einen freien Slug mit Zahl statt slug_taken.
    const admin = await run(["project", "create", "Mondbasis", "--json"]);
    expect([admin.code, JSON.parse(admin.stdout).slug]).toEqual([0, "mondbasis-2"]);

    const restricted = t.token(bot.id, { projects: [project.id] });
    const denied = await run(["project", "create", "Andere", "--json"], {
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

  test("project create --color (ADR 0029): die Farbe steht beim Projekt, ohne vergibt der Server eine, ein unbekannter Wert ist ein Aufruffehler", async () => {
    const bot = t.agent("farb-bot");
    const { token } = t.token(bot.id, { scopes: ["read", "write"] });
    const agent = { KISTE_SERVER: baseUrl, KISTE_TOKEN: token };
    const projectCount = async () => (await t.api("GET", "/projects")).body.items.length;

    const chosen = await run(
      ["project", "create", "Farbtest", "--color", "orchid", "--json"],
      agent,
    );
    expect(chosen.code, chosen.stderr).toBe(0);
    expect(JSON.parse(chosen.stdout)).toMatchObject({ slug: "farbtest", color: "orchid" });
    expect((await t.api("GET", "/projects/farbtest")).body.color).toBe("orchid");

    // Ohne `--color`, wie jede ältere CLI: Das Projekt entsteht, der Server wählt eine Farbe der Palette.
    const plain = await run(["project", "create", "Farblos", "--json"], agent);
    expect(plain.code, plain.stderr).toBe(0);
    expect(PROJECT_COLORS).toContain(JSON.parse(plain.stdout).color);

    const before = await projectCount();
    const unknown = await run(["project", "create", "Falsch", "--color", "pink"], agent);
    expect(unknown.code).toBe(2);
    expect(unknown.stderr).toContain(
      `--color must be one of ${PROJECT_COLORS.join(", ")}, not "pink".`,
    );
    expect(await projectCount()).toBe(before);
    for (const output of [chosen, plain, unknown]) {
      expect(output.stdout + output.stderr).not.toContain(token);
    }
  });

  test("Rohmaterial-Set (ADR 0021): set create --raw → set add → push → set built → set favorite; kein Kandidat wird kopiert", async () => {
    const bot = t.agent("roh-bot");
    const { token } = t.token(bot.id, { scopes: ["read", "write"] });
    const agent = { KISTE_SERVER: baseUrl, KISTE_TOKEN: token };
    await t.api("POST", "/projects", { name: "Zwerge" });

    const created = await run(
      ["set", "create", "zwerge", "Durst Lauf 1", "--raw", "--json"],
      agent,
    );
    expect(created.code, created.stderr).toBe(0);
    expect(JSON.parse(created.stdout)).toMatchObject({ ref: "zwerge/durst-lauf-1", raw: true });
    write("roh-1.bin", randomBytes(200));
    write("roh-2.bin", randomBytes(200));
    const added = await run(["set", "add", "zwerge/durst-lauf-1", "roh-1.bin", "roh-2.bin"], agent);
    expect(added.code, added.stderr).toBe(0);

    // Der Agent baut aus #1 das Asset und lädt es hoch; erst gemeldet kann #1 Favorit werden.
    write("durst.bin", randomBytes(100));
    const sources = '{"sources": ["zwerge/durst-lauf-1#1"]}';
    const pushed = await run(
      ["push", "durst.bin", "--new", "zwerge", "--provenance", sources, "--json"],
      agent,
    );
    expect(pushed.code, pushed.stderr).toBe(0);
    const asset = JSON.parse(pushed.stdout);
    expect(asset).toMatchObject({ ref: "zwerge/durst", currentVersion: 1 });
    const early = await run(["set", "favorite", "zwerge/durst-lauf-1", "1"], agent);
    expect(early.code).toBe(1);
    expect(early.stderr).toContain("kiste set built <project/set> <number>");

    const built = await run(
      ["set", "built", "zwerge/durst-lauf-1", "1", "--asset", "zwerge/durst"],
      agent,
    );
    expect(built.code, built.stderr).toBe(0);
    expect(built.stdout).toContain(
      "Built: candidate #1 of zwerge/durst-lauf-1 is zwerge/durst version 1.\nNext, mark it as your favorite",
    );
    const favorite = await run(["set", "favorite", "zwerge/durst-lauf-1", "1", "--json"], agent);
    expect(favorite.code, favorite.stderr).toBe(0);
    expect(JSON.parse(favorite.stdout)).toMatchObject({
      raw: true,
      favorite: 1,
      pick: 1,
      target: { ref: "zwerge/durst", version: 1 },
    });
    // Keine Kopie: Das Ziel hat weiter nur die hochgeladene Version.
    const versions = await t.api("GET", `/assets/${asset.id}/versions`);
    expect(versions.body.items).toHaveLength(1);

    const shown = await run(["show", "zwerge/durst-lauf-1"], agent);
    expect(shown.stdout).toContain(
      "Raw:       yes, the agent builds the target's versions from the candidates (kiste set built)\nTarget:    zwerge/durst, version 1 is the pick\n",
    );
    for (const output of [created, built, favorite, shown]) {
      expect(output.stdout + output.stderr).not.toContain(token);
    }
  });

  test("pull: ein beschädigter Blob im Speicher wird erkannt, es bleibt weder Datei noch Temp-Datei", async () => {
    await t.api("POST", "/projects", { name: "Schaden" });
    const original = randomBytes(5000);
    const sha256 = write("heil.bin", original);
    expect((await run(["push", "heil.bin", "--new", "schaden"])).code).toBe(0);
    // Gleiche Größe, anderer Inhalt: Der Server liefert, was auf der Platte liegt.
    writeFileSync(blobPath(sha256), randomBytes(5000));

    const target = await download();
    const result = await kiste(target.dir, ["pull", "schaden/heil", "-o", "kaputt.bin"], {
      env: adminEnv(),
    });
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("does not match the SHA-256");
    expect(result.stderr).toContain("Nothing was saved");
    expect(readdirSync(target.dir).sort()).toEqual([".config", "kiste.mjs"]);
  });

  test("sync (ADR 0026): zwei Repos mit verschiedenen Namen melden für dasselbe Projekt, beide Listen bleiben; Umbenennen zieht die Liste ohne Lücke um", async () => {
    await t.api("POST", "/projects", { name: "Teilen" });
    write("ton.bin", randomBytes(2000));
    expect((await run(["push", "ton.bin", "--new", "teilen"])).code).toBe(0);

    const consumers = async () =>
      (
        (await t.api("GET", "/projects/teilen/consumers")).body.items as {
          consumer: string;
          files: number;
        }[]
      ).map((c) => [c.consumer, c.files]);
    const repo = async (args: string[]) => {
      const dir = (await download()).dir;
      expect((await kiste(dir, ["init", ...args], { env: adminEnv() })).code).toBe(0);
      expect(
        (await kiste(dir, ["pull", "teilen/ton", "-o", "ton.bin"], { env: adminEnv() })).code,
      ).toBe(0);
      return dir;
    };
    // Der erste Name kommt aus dem Verzeichnis (zufälliger Name, daher nur gelesen), der zweite von --name.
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

    // Das zweite Repo wird umbenannt (#379): Der neue Name meldet sofort, erst dann verschwindet der alte.
    const renamed = await kiste(second, ["init", "--name", "spiel-c"], { env: adminEnv() });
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

    // Ein Projekt, das es nicht gibt, wird übersprungen; die übrigen sind gemeldet, der Exit-Code ist 1.
    const manifest = JSON.parse(readFileSync(join(second, "kiste.json"), "utf8"));
    writeFileSync(
      join(second, "kiste.json"),
      JSON.stringify({ ...manifest, projects: [...manifest.projects, "gibt-es-nicht"] }),
    );
    const partial = await kiste(second, ["sync", "--json"], { env: adminEnv() });
    expect(partial.code).toBe(1);
    expect(JSON.parse(partial.stdout)).toMatchObject({
      consumer: "spiel-c",
      skipped: ["gibt-es-nicht"],
    });
    expect(await consumers()).toContainEqual(["spiel-c", 1]);
  });

  // Der Server erlaubt in Dateipfaden jedes Zeichen außer `\\`, `..` und leeren Teilen, auch ESC und Zeilenumbrüche. Was
  // er liefert, darf das Terminal nicht steuern (zentral in `Output`, siehe ADR 0010).
  test("Dateipfade mit Terminal-Steuerzeichen erreichen stdout und stderr nur maskiert", async () => {
    await t.api("POST", "/projects", { name: "Terminal" });
    const esc = String.fromCharCode(0x1b);
    const evil = `x/${esc}[2J${esc}]0;pwned${String.fromCharCode(7)}\nkiste: gefaelscht.png`;
    const created = await t.api("POST", "/assets", {
      project: "terminal",
      name: "Falle",
      version: {
        files: [
          { path: "ok.bin", sha256: await t.upload("haupt"), role: "main" },
          { path: evil, sha256: await t.upload("extra"), role: "extra" },
        ],
      },
    });
    expect(created.status).toBe(201);
    const out = join(cli.dir, "falle-out");
    mkdirSync(out);

    const pulled = await run(["pull", "terminal/falle", "-o", out]);
    const shown = await run(["show", "terminal/falle"]);
    for (const result of [pulled, shown]) {
      expect(result.code).toBe(0);
      expect(result.stdout + result.stderr).not.toContain(esc);
      expect(result.stdout + result.stderr).not.toContain("\u0007");
    }
    expect(pulled.stderr).toContain("pull saves only the main file");
    expect(pulled.stderr.trimEnd().split("\n")).toHaveLength(1);
    // Mit --json bleibt der Wert, wie er ist (JSON maskiert die Zeichen selbst).
    const machine = await run(["show", "terminal/falle", "--json"]);
    expect(machine.stdout).not.toContain(esc);
    expect(
      JSON.parse(machine.stdout).versions[0].files.map((f: { path: string }) => f.path),
    ).toEqual(["ok.bin", evil]);
  });

  // Der Stand angefangener Uploads (`state.ts`): `HOME` (Windows: `LOCALAPPDATA`) der Aufrufe zeigt nach `cli.dir`.
  const stateFile = () => join(cli.dir, ".local", "state", "kiste", "uploads.json");

  // Über 50 MB geht der Upload nicht mehr in einem PUT (der Server lehnt das mit 413 ab), sondern in tus-Abschnitten.
  // 300 s, denn die Datei läuft durch Server, Festplatte und Hash, und der CI-Runner (NAS) ist langsam.
  test("eine Datei über 50 MB geht fortsetzbar hoch (tus) und kommt mit demselben Hash zurück", async () => {
    await t.api("POST", "/projects", { name: "Gross" });
    const big = randomBytes(DIRECT_UPLOAD_LIMIT + 1024 * 1024);
    const sha256 = write("gross.bin", big);

    const pushed = await run(["push", "gross.bin", "--new", "gross", "--json"]);
    expect(pushed.code).toBe(0);
    expect(JSON.parse(pushed.stdout)).toMatchObject({ ref: "gross/gross", currentVersion: 1 });
    const stored = await t.api("GET", `/assets/${JSON.parse(pushed.stdout).id}/versions/1`);
    expect(stored.body.files).toMatchObject([{ sha256, size: big.length }]);

    const target = await download();
    const pulled = await kiste(target.dir, ["pull", "gross/gross", "--json"], { env: adminEnv() });
    expect(pulled.code).toBe(0);
    expect(JSON.parse(pulled.stdout)).toMatchObject({ size: big.length, sha256 });
    expect(sha256Of(readFileSync(join(target.dir, "gross.bin")))).toBe(sha256);
    // Fertig: Von dem angefangenen Upload bleibt kein Stand zurück.
    expect(existsSync(stateFile())).toBe(false);
  }, 300_000);

  // Der Server hält die Antwort auf den dritten Abschnitt zurück; solange wartet die CLI, und Strg+C (ein echtes SIGINT)
  // trifft sie dort. Er hat dann genau zwei Abschnitte (16 MiB). 300 s wie beim Test davor: 60 MiB durch Server und Platte
  // auf dem langsamen CI-Runner (NAS), und zwar zweimal. Unter Windows kommt kein SIGINT an: `kill` beendet den
  // Kindprozess hart.
  test.skipIf(!posix)(
    "Strg+C mitten im Upload einer großen Datei: derselbe Befehl noch einmal setzt fort statt von vorn",
    async () => {
      await t.api("POST", "/projects", { name: "Fortsetzen" });
      const MiB = 1024 * 1024;
      const big = randomBytes(DIRECT_UPLOAD_LIMIT + 10 * MiB);
      const sha256 = write("lang.bin", big);
      const argv = ["push", "lang.bin", "--new", "fortsetzen", "--json"];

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
        // Der Prozess ist weg; die Antwort geht ins Leere, der Abschnitt wurde nie angenommen.
        release(new Response(null, { status: 500 }));
      }
      expect(first.code).toBe(1);
      expect(JSON.parse(first.stdout).error.code).toBe("cancelled");
      expect(JSON.parse(readFileSync(stateFile(), "utf8")).uploads).toMatchObject([
        // Der Prozess kennt sein Verzeichnis aufgelöst (macOS: /private/var statt /var).
        { path: join(realpathSync(cli.dir), "lang.bin"), size: big.length },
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
      // Kein neuer Upload (`POST /uploads`), kein Byte vor 16 MiB noch einmal.
      expect(uploads.map((r) => r.method)).not.toContain("POST");
      expect(uploads[0]?.method).toBe("HEAD");
      // 60 MiB in Abschnitten zu 8 MiB: Die ersten zwei hat der Server, es folgen die Abschnitte ab 16 MiB.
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

  // `process.once("SIGINT")` im Bundle: Strg+C bricht die laufende Anfrage ab, statt den Prozess zu töten oder zu hängen.
  // Unter Windows kommt kein SIGINT an (siehe oben).
  test.skipIf(!posix)(
    "Strg+C bricht eine Anfrage ab, die der Server nie beantwortet: Exit 1, „Cancelled“",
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
            KISTE_TOKEN: "irgendein-token-0123456789",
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

// Der Feedback-Kreislauf (F-62, F-64) über die Kommandozeile gegen den echten Server, mit dem gebauten Bundle: Der Agent
// arbeitet nur mit `kiste`, der Mensch (Session) über die API. Jeder Test startet viele Node-Prozesse; 120 s statt der 5 s
// von Vitest, weil der CI-Runner (NAS) langsam ist.
describe("kiste.mjs: Review- und Kandidaten-Befehle", { timeout: 120_000 }, () => {
  let cli: Awaited<ReturnType<typeof download>>;
  beforeAll(async () => {
    cli = await download();
    await t.api("POST", "/projects", { name: "Review" });
  }, 60_000);

  /** Dateien neben `kiste.mjs` (das Arbeitsverzeichnis der Aufrufe), auf der Kommandozeile mit ihrem Namen angegeben. */
  const write = (name: string, data: Uint8Array | string) => {
    writeFileSync(join(cli.dir, name), data);
    return typeof data === "string" ? sha256Of(Buffer.from(data)) : sha256Of(data);
  };
  /** Ein Agent mit eigenem Token: der Akteur von `kiste feedback`. */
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
  /** `kiste … --json` ausführen und das Dokument lesen; Exit 0 und leeres stderr gehören dazu. */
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

  test("Set mit 5 Bildern anlegen → Mensch: Keiner passt → feedback zeigt es → promote --new → Mensch kommentiert → antworten → push neue Version → comment --resolve → feedback leer", async () => {
    const bot = agent("review-bot");
    const rainer = t.user("rainer", { projects: { review: "editor" } });
    const outputs: string[] = [];
    const seen = async (args: string[]) => {
      const result = await bot.run(args);
      outputs.push(result.stdout, result.stderr);
      return result;
    };

    // 1. Das Set und fünf Bilder, drei mit eigener Herkunft aus einer JSONL-Datei.
    const set = JSON.parse(
      (
        await seen([
          "set",
          "create",
          "review",
          "Lauf 1",
          "--provenance",
          '{"tool": "comfyui"}',
          "--json",
        ])
      ).stdout,
    );
    expect(set).toMatchObject({ ref: "review/lauf-1", kind: "candidate_set" });
    const names = [1, 2, 3, 4, 5].map((n) => `bild-${n}.png`);
    for (const name of names) write(name, randomBytes(2000));
    write(
      "herkunft.jsonl",
      [1, 2, 3]
        .map((n) =>
          JSON.stringify({ file: `./bild-${n}.png`, seed: 100 + n, prompt: `Anker ${n}` }),
        )
        .join("\n"),
    );
    const added = await seen([
      "set",
      "add",
      "review/lauf-1",
      ...names,
      "--provenance-from",
      "herkunft.jsonl",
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
      prompt: "Anker 2",
    });
    expect(stored.body.candidates[4].provenance).toMatchObject({ tool: "comfyui" });
    expect(stored.body.candidates[4].provenance.seed).toBeUndefined();

    // 2. Der Mensch entscheidet „Keiner passt“, mit Gründen und Notiz.
    const decided = await rainer.request("PUT", `/candidate-sets/${set.id}/decision`, {
      kind: "none",
      reasons: ["style"],
      note: "Zu glatt",
    });
    expect(decided.status).toBe(200);

    // 3. Der Agent sieht die Entscheidung (menschenlesbar und als JSON), ohne Markierungen (#295) …
    const review = await json(bot.run, ["feedback"]);
    expect(review.groups).toHaveLength(1);
    expect(review.groups[0]).toMatchObject({
      ref: "review/lauf-1",
      kind: "candidate_set",
      threads: [],
      decision: { kind: "none", reasons: ["style"], note: "Zu glatt", by: { handle: "rainer" } },
    });
    expect(review.groups[0]).not.toHaveProperty("marks");
    const human = await seen(["feedback"]);
    expect(human.stdout).toContain("review/lauf-1  Lauf 1  (candidate set)");
    expect(human.stdout).toMatch(/^ {2}Decision: none fits, by @rainer, /m);
    expect(human.stdout).toContain("    Reasons: style\n    Note:\n      Zu glatt\n");
    expect(human.stdout).not.toMatch(/MARK|favorite|Run decision/);
    expect(human.stdout).toMatch(/\nNext call: kiste feedback --since \d{4}-\d\d-\d\dT[\d:.]+Z\n$/);

    // 4. … und behält zwei Kandidaten als eigenes Asset: Nummern werden auf IDs abgebildet, Reihenfolge der
    // Kommandozeile gilt. In ein bestehendes Asset geht es nicht mehr (`--asset`, ADR 0020).
    const into = await seen(["set", "promote", "review/lauf-1", "4", "--asset", "review/lauf-1"]);
    expect([into.code, into.stdout]).toEqual([2, ""]);
    expect(into.stderr).toContain("set promote has no --asset any more");
    const promoted = JSON.parse(
      (await seen(["set", "promote", "review/lauf-1", "4", "2", "--new", "Anker", "--json"]))
        .stdout,
    );
    expect(promoted.asset).toMatchObject({ ref: "review/anker", currentVersion: 2 });
    expect(
      promoted.versions.map(
        (v: { provenance: { candidate: { number: number } } }) => v.provenance.candidate.number,
      ),
    ).toEqual([4, 2]);
    const again = await seen([
      "set",
      "promote",
      "review/lauf-1",
      "2",
      "--new",
      "Nochmal",
      "--json",
    ]);
    expect(again.code).toBe(1);
    expect(JSON.parse(again.stdout).error.message).toContain("Bereits behalten");

    // 5. Der Mensch kommentiert die behaltene Version 2.
    const root = await rainer.request("POST", `/assets/${promoted.asset.id}/comments`, {
      body: "Der Rost ist **zu orange**",
      version: 2,
    });
    expect(root.status).toBe(201);

    // 6. `feedback --since` zeigt den Kommentar einmal; Behalten ist kein Feedback, die Entscheidung lag davor.
    const pending = await json(bot.run, ["feedback", "--since", review.nextSince]);
    const anker = pending.groups.find((g: { ref: string }) => g.ref === "review/anker");
    expect(anker.threads).toHaveLength(1);
    expect(anker.threads[0]).toMatchObject({
      id: root.body.id,
      version: 2,
      reasons: ["own_version"],
    });
    expect(anker.threads[0].comments[0].body).toBe("Der Rost ist **zu orange**");
    expect(pending.groups.map((g: { ref: string }) => g.ref)).toEqual(["review/anker"]);
    const thread = await seen(["feedback", "--since", review.nextSince]);
    expect(thread.stdout).toContain(`Thread ${root.body.id}  v2  (yours)`);
    expect(thread.stdout).toContain("      Der Rost ist **zu orange**");

    // 7. Der Agent antwortet im Thread, schiebt eine neue Version nach und erledigt den Thread damit.
    const reply = await json(bot.run, ["comment", "--reply", root.body.id, "Wird dunkler"]);
    expect(reply).toMatchObject({
      parentId: root.body.id,
      version: 2,
      author: { handle: "review-bot" },
    });
    write("anker-v3.png", randomBytes(3000));
    const pushed = await json(bot.run, ["push", "anker-v3.png", "--asset", "review/anker"]);
    expect(pushed.number).toBe(3);
    const resolved = await json(bot.run, ["comment", "--resolve", root.body.id, "--fixed-in", "3"]);
    expect(resolved).toMatchObject({ id: root.body.id, state: "resolved", resolvedInVersion: 3 });
    expect((await t.api("GET", `/comments/${root.body.id}`)).body).toMatchObject({
      state: "resolved",
      resolvedInVersion: 3,
    });

    // 8. Nichts mehr offen: `feedback` seit dem letzten Abruf ist leer, und der Thread fehlt auch ohne `--since`.
    const empty = await json(bot.run, ["feedback", "--since", pending.nextSince]);
    expect(empty.groups).toEqual([]);
    const all = await json(bot.run, ["feedback"]);
    expect(all.groups.find((g: { ref: string }) => g.ref === "review/anker")).toBeUndefined();
    for (const output of outputs) expect(output).not.toContain(bot.token);
  });

  test("verortete Kommentare: Mensch setzt einen Punkt im Bild → feedback zeigt ihn mit Pixeln → comment --at legt einen Thread an → show nennt beide; eine Option, die nicht zur Datei passt, endet mit Exit 2", async () => {
    const bot = agent("anchor-bot");
    const anna = t.user("anchor-anna", { projects: { review: "editor" } });
    // Ein echtes Bild von 64 × 48 Pixeln; seine Größe trägt der Metadaten-Job ein.
    write(
      "rost.png",
      readFileSync(new URL("../../../packages/core/test/fixtures/comfyui.png", import.meta.url)),
    );
    const pushed = await json(bot.run, ["push", "rost.png", "--new", "review"]);
    expect(pushed).toMatchObject({ ref: "review/rost", currentVersion: 1 });
    await t.drain();

    // 1. Der Mensch setzt einen Punkt, der Agent sieht ihn mit Pixeln (0.61 × 64 und 0.56 × 48, gerundet).
    const pin = await anna.request("POST", `/assets/${pushed.id}/comments`, {
      body: "Rost zu orange",
      anchor: { kind: "point", x: 0.61, y: 0.56 },
    });
    expect(pin.status).toBe(201);
    const seen = await bot.run(["feedback"]);
    expect(seen.code).toBe(0);
    expect(seen.stdout).toContain(`  Thread ${pin.body.id}  v1  (yours)`);
    expect(seen.stdout).toContain("    Location: x 0.61 · y 0.56 (px 39/27)\n");
    const machine = await json(bot.run, ["feedback"]);
    const group = machine.groups.find((g: { ref: string }) => g.ref === "review/rost");
    expect(group.threads[0]).toMatchObject({
      id: pin.body.id,
      anchor: { kind: "point", x: 0.61, y: 0.56 },
      anchorPx: { x: 39, y: 27 },
    });

    // 2. Der Agent verortet selbst: normiert und in Pixeln (32 / 64 und 24 / 48).
    const normalized = await bot.run([
      "comment",
      "review/rost",
      "Rost zu orange",
      "--at",
      "0.61,0.56",
    ]);
    expect(normalized.code).toBe(0);
    expect(normalized.stdout).toMatch(
      /^Commented on review\/rost v1 at x 0\.61 · y 0\.56 \(px 39\/27\) \(comment [\w-]+\)\.\n$/,
    );
    const pixels = await json(bot.run, ["comment", "review/rost", "Kante", "--at", "32px,24px"]);
    expect(pixels).toMatchObject({
      anchor: { kind: "point", x: 0.5, y: 0.5 },
      anchorPx: { x: 32, y: 24 },
    });
    const stored = await t.api("GET", `/comments/${pixels.id}`);
    expect(stored.body.anchor).toEqual({ kind: "point", x: 0.5, y: 0.5 });

    // 3. `show` nennt die verorteten Threads.
    const shown = await bot.run(["show", "review/rost"]);
    expect(shown.stdout).toContain("@ x 0.61 · y 0.56: Rost zu orange");
    expect(shown.stdout).toContain("@ x 0.5 · y 0.5: Kante");

    // 4. Eine Zeit passt nicht zu einem Bild: Exit 2 und der Hinweis, was passt; nichts wurde angelegt.
    const wrong = await bot.run(["comment", "review/rost", "x", "--at-time", "1-2"]);
    expect(wrong.code).toBe(2);
    expect(wrong.stderr).toBe(
      "kiste: --at-time marks a time range in audio or video, but review/rost v1 is an image (rost.png). Use --at <x>,<y>.\n",
    );
    const all = await t.api("GET", `/assets/${pushed.id}/comments`);
    expect(all.body.items).toHaveLength(3);

    // 5. Ein Kandidat ist eine Version seines Sets: Die Nummer von --version nennt ihn, Pixel gelten für sein Bild.
    const set = await json(bot.run, ["set", "create", "review", "Rost-Lauf"]);
    await json(bot.run, ["set", "add", set.ref, "rost.png"]);
    await t.drain();
    const candidate = await json(bot.run, [
      "comment",
      set.ref,
      "Hier",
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
    const sheet = await bot.run(["comment", set.ref, "Dort", "--at-line", "3", "--version", "1"]);
    expect(sheet.code).toBe(2);
    expect(sheet.stderr).toContain(`but ${set.ref} candidate #1 is an image (rost.png)`);
  });

  test("feedback --since <nextSince> zeigt eine Entscheidung nur einmal; eine neue danach genau einmal", async () => {
    const bot = agent("sichter-bot");
    const rainer = t.user("sichter", { projects: { review: "editor" } });
    for (const name of ["s-1.png", "s-2.png", "s-3.png"]) write(name, randomBytes(500));
    const set = await json(bot.run, ["set", "create", "review", "Lauf 2"]);
    await json(bot.run, ["set", "add", set.ref, "s-1.png", "s-2.png", "s-3.png"]);
    const decide = (body: Record<string, unknown>) =>
      rainer.request("PUT", `/candidate-sets/${set.id}/decision`, body);
    const kinds = (feedback: { groups: { decision: { kind: string } | null }[] }) =>
      feedback.groups.flatMap((g) => (g.decision ? [g.decision.kind] : []));

    expect((await decide({ kind: "none" })).status).toBe(200);
    const first = await json(bot.run, ["feedback"]);
    expect(kinds(first)).toEqual(["none"]);

    // Derselbe Zeitpunkt noch einmal: Die Entscheidung kam schon, es kommt nichts.
    const second = await json(bot.run, ["feedback", "--since", first.nextSince]);
    expect(second.groups).toEqual([]);

    // Der Mensch nimmt doch #2: Die neue Entscheidung ersetzt die alte und kommt einmal.
    expect((await decide({ kind: "picked", number: 2, makeCurrent: true })).status).toBe(200);
    const third = await json(bot.run, ["feedback", "--since", second.nextSince]);
    expect(kinds(third)).toEqual(["picked"]);
    const fourth = await json(bot.run, ["feedback", "--since", third.nextSince]);
    expect(fourth.groups).toEqual([]);
  });

  test("Entscheidung: feedback zeigt „Keiner passt“ mit Gründen und Notiz; set create --derived-from beendet sie, ein ungültiger Verweis (#99) endet mit Exit 2 und nennt die gültigen Nummern", async () => {
    const bot = agent("lauf-bot");
    const human = t.user("lauf-mensch", { projects: { review: "editor" } });
    for (const name of ["l-1.png", "l-2.png", "l-3.png"]) write(name, randomBytes(500));
    const set = await json(bot.run, ["set", "create", "review", "Lauf 7"]);
    await json(bot.run, ["set", "add", set.ref, "l-1.png", "l-2.png", "l-3.png"]);

    // Der Mensch entscheidet über den Lauf: Keiner passt, mit Gründen und Notiz.
    const decided = await human.request("PUT", `/candidate-sets/${set.id}/decision`, {
      kind: "none",
      reasons: ["detail", "style"],
      note: "Mehr wie 1,\nweniger glatt",
    });
    expect(decided.status).toBe(200);

    const feedback = await bot.run(["feedback"]);
    expect(feedback.code).toBe(0);
    expect(feedback.stderr).toBe("");
    expect(feedback.stdout).toMatch(
      /^ {2}Decision: none fits, by @lauf-mensch, \d{4}-\d\d-\d\d \d\d:\d\d UTC$/m,
    );
    expect(feedback.stdout).toContain(
      "    Reasons: style, level of detail\n    Note:\n      Mehr wie 1,\n      weniger glatt\n",
    );
    expect(feedback.stdout).not.toContain("Run decision");
    // --json: die Entscheidung, wie der Server sie liefert.
    const machine = await json(bot.run, ["feedback"]);
    const group = machine.groups.find((g: { ref: string }) => g.ref === set.ref);
    expect(group.decision).toEqual({
      kind: "none",
      pick: null,
      favorite: null,
      reasons: ["style", "detail"],
      note: "Mehr wie 1,\nweniger glatt",
      by: expect.objectContaining({ handle: "lauf-mensch" }),
      at: decided.body.decision.at,
    });
    expect(group).not.toHaveProperty("outcome");

    // Ein Verweis auf einen Kandidaten, den es nicht gibt: Exit 2, die Meldung nennt die gültigen Nummern, nichts entsteht.
    const sets = async () =>
      (await t.api("GET", "/projects/review/candidate-sets?limit=200")).body.items;
    const before = (await sets()).length;
    const wrong = await bot.run([
      "set",
      "create",
      "review",
      "Lauf 8",
      "--derived-from",
      `${set.ref}#99`,
    ]);
    expect(wrong.code).toBe(2);
    expect(wrong.stdout).toBe("");
    expect(wrong.stderr).toContain("vorhanden sind 1 bis 3");
    expect(wrong.stderr).not.toContain(bot.token);
    const badValue = await bot.run([
      "set",
      "create",
      "review",
      "Lauf 8",
      "--derived-from",
      set.ref,
    ]);
    expect(badValue.code).toBe(2);
    expect(await sets()).toHaveLength(before);
    expect((await json(bot.run, ["feedback"])).groups[0].decision).not.toBeNull();

    // Der Folgelauf nennt seine Ursprünge: Die Ausgabe nennt die Kette, und der Punkt ist weg.
    const follow = await bot.run([
      "set",
      "create",
      "review",
      "Lauf 8",
      "--derived-from",
      `${set.ref}#1,#3`,
    ]);
    expect(follow.code).toBe(0);
    expect(follow.stderr).toBe("");
    expect(follow.stdout).toContain(`Derived from: ${set.ref}#1,#3 (Lauf 7)\n`);
    const after = await bot.run(["feedback"]);
    expect(after.stdout).not.toContain(`${set.ref}  Lauf 7  (candidate set)`);
    expect(after.stdout).not.toContain("Decision:");
    expect(
      (await json(bot.run, ["feedback"])).groups.find((g: { ref: string }) => g.ref === set.ref),
    ).toBeUndefined();

    // show nennt die Kette des neuen Sets, auch mit --json.
    const shown = await bot.run(["show", "review/lauf-8"]);
    expect(shown.stdout).toContain(`Derived from: ${set.ref}#1,#3 (Lauf 7)\n`);
    const shownJson = await json(bot.run, ["show", "review/lauf-8"]);
    expect(shownJson.derivedFrom.map((d: { number: number }) => d.number)).toEqual([1, 3]);
    for (const output of [feedback, wrong, follow, after, shown]) {
      expect(output.stdout + output.stderr).not.toContain(bot.token);
    }
  });

  test("Favorit (ADR 0020): set create --target → set favorite macht #2 zur aktuellen Version → Mensch nimmt #3 → feedback nennt Entscheidung und Thread → show zeigt Ziel, Favorit und Wahl", async () => {
    const bot = agent("favorit-bot");
    const human = t.user("favorit-mensch", { projects: { review: "editor" } });
    const first = await t.upload(randomBytes(400), "image/png");
    const anchor = (
      await t.api("POST", "/assets", {
        project: "review",
        name: "Boje",
        version: { files: [{ path: "boje.png", sha256: first, role: "main" }] },
      })
    ).body;
    for (const name of ["f-1.png", "f-2.png", "f-3.png"]) write(name, randomBytes(500));
    const created = await bot.run([
      "set",
      "create",
      "review",
      "Boje, Lauf 1",
      "--target",
      "review/boje",
    ]);
    expect(created.code, created.stderr).toBe(0);
    expect(created.stdout).toContain("Target: review/boje\n");
    const set = await json(bot.run, ["show", "review/boje-lauf-1"]);
    await json(bot.run, ["set", "add", "review/boje-lauf-1", "f-1.png", "f-2.png", "f-3.png"]);

    const favorite = await bot.run(["set", "favorite", "review/boje-lauf-1", "2"]);
    expect(favorite.code, favorite.stderr).toBe(0);
    expect(favorite.stdout).toContain("Favorite of review/boje-lauf-1: candidate #2.\n");
    expect(favorite.stdout).toContain(
      "It is now review/boje version 2, the current version (draft).\n",
    );
    expect(favorite.stdout).toContain("Keep working with: kiste pull review/boje\n");
    const boje = (await t.api("GET", `/assets/${anchor.id}`)).body;
    expect(boje).toMatchObject({ currentVersion: 2, status: "draft" });

    const decided = await human.request("PUT", `/candidate-sets/${set.asset.id}/decision`, {
      kind: "picked",
      number: 3,
      makeCurrent: true,
    });
    expect(decided.status, JSON.stringify(decided.body)).toBe(200);
    const feedback = await bot.run(["feedback"]);
    expect(feedback.code).toBe(0);
    expect(feedback.stdout).toMatch(
      /^ {2}Decision: picked #3 \(your favorite was #2\), by @favorit-mensch, \d{4}-\d\d-\d\d \d\d:\d\d UTC$/m,
    );
    expect(feedback.stdout).toContain("    Pick: review/boje v3  ");
    // Der Thread steht am Kandidaten #3, in der Gruppe des Sets (ADR 0021), nicht am Ziel.
    expect(feedback.stdout).toMatch(/^ {2}Thread \S+ {2}candidate #3 {2}\(yours\) {2}open since /m);
    expect(feedback.stdout).toContain("      Gewählt: #3 statt deines Favoriten #2.\n");
    expect(feedback.stdout).not.toContain("review/boje  Boje  (asset");

    // Nach der Entscheidung: kein Favorit mehr (Exit 1 mit Hinweis), show nennt Ziel, Favorit und Wahl.
    const late = await bot.run(["set", "favorite", "review/boje-lauf-1", "1"]);
    expect(late.code).toBe(1);
    expect(late.stderr).toContain("Create a follow-up set");
    const shown = await bot.run(["show", "review/boje-lauf-1"]);
    expect(shown.stdout).toContain(
      "Target:    review/boje, version 3 is the pick\nFavorite:  #2 (the agent's)\nPick:      #3\n",
    );
    for (const output of [created, favorite, feedback, late, shown]) {
      expect(output.stdout + output.stderr).not.toContain(bot.token);
    }
  });

  test("101 Dateien sind zwei Stapel; derselbe Befehl mit demselben Schlüssel legt nichts doppelt an", async () => {
    const bot = agent("stapel-bot");
    const set = await json(bot.run, ["set", "create", "review", "Lauf 3"]);
    const names = Array.from({ length: 101 }, (_, i) => `stapel-${String(i).padStart(3, "0")}.png`);
    for (const [i, name] of names.entries())
      write(name, `Bild ${i} ${randomBytes(8).toString("hex")}`);
    const argv = ["set", "add", set.ref, ...names, "--idempotency-key", "stapel-lauf"];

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

    // Der Befehl noch einmal, als wäre die Antwort verloren gegangen: Es kommen die gespeicherten Antworten.
    const second = await json(bot.run, argv);
    expect(second.items.map((c: { id: string }) => c.id)).toEqual(
      first.items.map((c: { id: string }) => c.id),
    );
    expect(
      (await t.api("GET", `/candidate-sets/${set.id}?limit=200`)).body.candidates,
    ).toHaveLength(101);
    expect(posts()).toHaveLength(4);
  });

  test("set add mit Renditions aus --provenance-from: jeder Kandidat trägt seine preview-glb mit dem richtigen Hash", async () => {
    // Ein Mensch, der ausdrücklich als Bearbeiter beitritt: Die Rollen gelten (ADR 0016).
    const human = t.user("modell-mensch", { projects: { review: "editor" } });
    const { token } = t.token(human.id);
    const run = (args: string[]) =>
      kiste(cli.dir, args, { env: { KISTE_SERVER: baseUrl, KISTE_TOKEN: token } });
    const set = await json(run, ["set", "create", "review", "Modelle 1"]);
    // Die .blend-Inhalte sind Platzhalter; wie beim push-Test mit --rendition geht es um den Weg bis zur Rendition.
    const blends = ["boot-a.blend", "boot-b.blend", "boot-c.blend"];
    for (const name of blends)
      write(name, Buffer.concat([Buffer.from("BLENDER-v400"), randomBytes(100)]));
    const ownSha = write("boot-a.glb", randomBytes(2000));
    const sharedSha = write("boot-geteilt.glb", randomBytes(1500));
    writeFileSync(
      join(cli.dir, "modelle.jsonl"),
      [
        { file: "boot-a.blend", seed: 3, renditions: { "preview-glb": "boot-a.glb" } },
        { file: "boot-b.blend", renditions: { "preview-glb": "boot-geteilt.glb" } },
        { file: "boot-c.blend", renditions: { "preview-glb": "boot-geteilt.glb" } },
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
      "modelle.jsonl",
    ]);
    expect(added.items).toHaveLength(3);
    // Zwei Renditions (die geteilte einmal) und drei Dateien.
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
    // `renditions` gehört nicht zur Herkunft.
    const first = await t.api("GET", `/assets/${set.id}/versions/${added.items[0].number}`);
    expect(first.body.provenance).toEqual({ seed: 3 });
  });

  test("set create: derselbe --idempotency-key in einem neuen Lauf gibt dasselbe Set zurück, ohne Schlüssel entsteht ein zweites", async () => {
    const bot = agent("anleg-bot");
    const argv = ["set", "create", "review", "Lauf 6", "--idempotency-key", "anlegen-1"];
    const first = await json(bot.run, argv);
    const again = await json(bot.run, argv);
    expect(again.id).toBe(first.id);
    expect(first.ref).toBe("review/lauf-6");
    const sets = () => t.api("GET", "/projects/review/candidate-sets?limit=200");
    expect(
      (await sets()).body.items.filter((s: { slug: string }) => s.slug.startsWith("lauf-6")),
    ).toHaveLength(1);

    // Der neue Lauf mit anderem Namen, aber demselben Schlüssel, ist ein Fehler, kein zweites Set.
    const reused = await bot.run([
      "set",
      "create",
      "review",
      "Anderer Name",
      "--idempotency-key",
      "anlegen-1",
    ]);
    expect(reused.code).toBe(1);
    expect(reused.stderr).toContain(
      "This idempotency key was already used for a different request",
    );

    const second = await json(bot.run, ["set", "create", "review", "Lauf 6"]);
    expect(second.ref).toBe("review/lauf-6-2");
    expect(reused.stdout + reused.stderr).not.toContain(bot.token);
  });

  test("ein Set ist kein Asset und umgekehrt: push und set add lehnen es ab, nichts wird hochgeladen", async () => {
    const bot = agent("grenz-bot");
    write("grenze.png", randomBytes(300));
    const set = await json(bot.run, ["set", "create", "review", "Lauf 4"]);
    const asset = await json(bot.run, [
      "push",
      "grenze.png",
      "--new",
      "review",
      "--name",
      "Grenze",
    ]);
    const blobsBefore = t.db.select().from(schema.blobs).all().length;
    write("neu.png", randomBytes(300));

    const toSet = await bot.run(["push", "neu.png", "--asset", set.ref]);
    expect(toSet.code).toBe(1);
    expect(toSet.stderr).toContain('"kiste set add"');
    const toAsset = await bot.run(["set", "add", asset.ref, "neu.png"]);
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

  test("das Admin-Token hat kein Feedback: Exit 1 mit der Meldung des Servers; unbekannte Nummer bei promote: Exit 2", async () => {
    const admin = (args: string[]) => kiste(cli.dir, args, { env: adminEnv() });
    const feedback = await admin(["feedback", "--json"]);
    expect(feedback.code).toBe(1);
    expect(JSON.parse(feedback.stdout).error.code).toBe("forbidden");

    const set = JSON.parse((await admin(["set", "create", "review", "Lauf 5", "--json"])).stdout);
    write("e-1.png", randomBytes(100));
    expect((await admin(["set", "add", set.ref, "e-1.png"])).code).toBe(0);
    const unknown = await admin(["set", "promote", set.ref, "1", "7", "--new", "Nichts"]);
    expect(unknown.code).toBe(2);
    expect(unknown.stderr).toContain(`${set.ref} has no candidate 7. Nothing was kept.`);
    // Ein 64-Bit-Seed als Zahl würde von JSON gerundet: Die CLI lehnt ihn ab, bevor etwas hochgeladen wird.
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
    // Nichts ist behalten: Kandidat 1 lässt sich noch behalten.
    expect((await admin(["set", "promote", set.ref, "1", "--new", "Eins"])).code).toBe(0);
    for (const output of [feedback, unknown]) {
      expect(output.stdout + output.stderr).not.toContain(TEST_TOKEN);
    }
  });
});
