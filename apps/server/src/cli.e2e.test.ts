// Die CLI als Ganzes, wie ein Benutzer sie bekommt: mit Vite bauen, von einem echten Server herunterladen
// (`GET /cli/kiste.mjs`) und in einem leeren Verzeichnis mit `node kiste.mjs …` ausführen, ohne Repo und ohne npm.
// Das Bundle entsteht hier selbst (in einem Temp-Verzeichnis, `packages/cli/dist` bleibt unberührt), damit `pnpm test`
// ohne vorheriges `pnpm build` auskommt und der Test den Bau mitprüft.
import { spawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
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

beforeAll(async () => {
  const bundleDir = join(root, "build");
  await buildCli(bundleDir);
  t = testApp({ cliBundle: join(bundleDir, "kiste.mjs") });
  server = serve({ fetch: (req, env) => t.app.fetch(req, env), port: 0, hostname: "127.0.0.1" });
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
  options: { env?: Record<string, string>; stdin?: string; config?: string } = {},
) {
  return new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve, reject) => {
    const child = spawn(process.execPath, ["kiste.mjs", ...args], {
      cwd: dir,
      env: {
        PATH: process.env.PATH ?? "",
        HOME: dir,
        XDG_CONFIG_HOME: options.config ?? join(dir, ".config"),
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
