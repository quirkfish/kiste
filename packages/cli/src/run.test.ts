import { chmodSync, existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { PassThrough } from "node:stream";
import type { Me } from "@kiste/api";
import { describe, expect, test } from "vitest";
import { saveConfig } from "./config.ts";
import type { Input } from "./prompt.ts";
import {
  configHome,
  json,
  kiste,
  ME_TOKEN,
  SERVER,
  stubFetch,
  stubServer,
  TOKEN,
  tempDir,
} from "./testing.ts";
import { CLI_VERSION } from "./version.ts";

const env = { KISTE_SERVER: SERVER, KISTE_TOKEN: TOKEN };
const posix = process.platform !== "win32";

/** Das Token steht weder in stdout noch in stderr. */
function expectNoToken(result: { stdout: string; stderr: string }, token = TOKEN) {
  expect(result.stdout).not.toContain(token);
  expect(result.stderr).not.toContain(token);
}

// Fehler von `fetch` oder aus einer Bibliothek, die das Token enthalten (Header, URL, Body): der schlimmste Fall.
const LEAKING_ERRORS: [string, () => Error][] = [
  ["Error", () => new Error(`request failed: Authorization: Bearer ${TOKEN}`)],
  [
    "TypeError mit Ursache",
    () => new TypeError("fetch failed", { cause: new Error(`bad header Bearer ${TOKEN}`) }),
  ],
  ["TypeError ohne Ursache", () => new TypeError(`Invalid value ${TOKEN}`)],
  ["SyntaxError", () => new SyntaxError(`Unexpected token in "${TOKEN}"`)],
  ["Fehler mit Stack", () => Object.assign(new Error("x"), { stack: `Error: ${TOKEN}\n    at x` })],
];

describe("whoami", () => {
  test("zeigt Server, Benutzer, Anmeldung, Scopes und Projekte", async () => {
    const { fetch, seen } = stubServer({ me: ME_TOKEN });
    const result = await kiste(["whoami"], { env, fetch });
    expect(result.code).toBe(0);
    expect(result.stdout).toBe(
      [
        `Server:   ${SERVER}`,
        "User:     Bot (@bot)",
        'Auth:     API token "ci" (kiste_AbCd…)',
        "Scopes:   read",
        "Projects: space-boys (editor), moon (editor)",
        "",
      ].join("\n"),
    );
    expect(result.stderr).toBe("");
    expect(seen).toEqual([
      { method: "GET", url: `${SERVER}/api/v1/auth/me`, authorization: `Bearer ${TOKEN}` },
    ]);
    expectNoToken(result);
  });

  test("Admin-Token: kein Benutzer", async () => {
    const result = await kiste(["whoami"], { env });
    expect(result.stdout).toContain("User:     none (admin token)");
    expect(result.stdout).toContain("Auth:     admin token");
    expect(result.stdout).toContain("Projects: all (as project_admin)\n");
  });

  test("Projekte: all (mit Rolle, wenn einheitlich) nur bei allProjects, none bei leerer Liste, sonst slug (Rolle)", async () => {
    const one = [{ id: "p1", slug: "space-boys", role: "viewer" as const }];
    const mixed = [
      { id: "p2", slug: "moon", role: "commenter" as const },
      { id: "p1", slug: "space-boys", role: "editor" as const },
    ];
    for (const [me, expected] of [
      [{ allProjects: true, projects: [] }, "Projects: all"],
      [{ allProjects: true, projects: one }, "Projects: all (as viewer)"],
      [{ allProjects: true, projects: mixed }, "Projects: all"],
      [{ allProjects: false, projects: [] }, "Projects: none (no project role)"],
      [{ allProjects: false, projects: one }, "Projects: space-boys (viewer)"],
    ] as const) {
      const fetch = stubServer({ me: { ...ME_TOKEN, ...me } }).fetch;
      const result = await kiste(["whoami"], { env, fetch });
      expect(result.stdout, JSON.stringify(me)).toContain(`${expected}\n`);
      expectNoToken(result);
    }
  });

  test("Token eines Menschen mit zwei Rollen: slug (Rolle) je Projekt, in der Reihenfolge des Servers", async () => {
    const me = {
      ...ME_TOKEN,
      user: { id: "u2", handle: "ada", name: "Ada", kind: "human", isAdmin: false },
      projects: [
        { id: "p2", slug: "moon", role: "commenter" },
        { id: "p1", slug: "space-boys", role: "editor" },
      ],
    } satisfies Me;
    const result = await kiste(["whoami"], { env, fetch: stubServer({ me }).fetch });
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("User:     Ada (@ada)\n");
    expect(result.stdout).toContain("Projects: moon (commenter), space-boys (editor)\n");
    expectNoToken(result);
  });

  test("mehr als acht Projekte: die ersten acht, dann „and N more“", async () => {
    const projects = Array.from({ length: 11 }, (_, i) => ({
      id: `p${i}`,
      slug: `p-${String(i).padStart(2, "0")}`,
      role: i % 2 === 0 ? ("viewer" as const) : ("editor" as const),
    }));
    const result = await kiste(["whoami"], {
      env,
      fetch: stubServer({ me: { ...ME_TOKEN, projects } }).fetch,
    });
    expect(result.stdout).toContain(
      "Projects: p-00 (viewer), p-01 (editor), p-02 (viewer), p-03 (editor), p-04 (viewer), " +
        "p-05 (editor), p-06 (viewer), p-07 (editor), … and 3 more\n",
    );
    // Genau acht: keine Zusatzangabe.
    const eight = await kiste(["whoami"], {
      env,
      fetch: stubServer({ me: { ...ME_TOKEN, projects: projects.slice(0, 8) } }).fetch,
    });
    expect(eight.stdout).toContain("p-07 (editor)\n");
    expectNoToken(result);
  });

  test("--json: ein JSON-Dokument mit der Antwort des Servers, vor oder nach dem Befehl", async () => {
    for (const argv of [
      ["--json", "whoami"],
      ["whoami", "--json"],
    ]) {
      const result = await kiste(argv, { env, fetch: stubServer({ me: ME_TOKEN }).fetch });
      expect(result.code).toBe(0);
      const parsed = JSON.parse(result.stdout);
      expect(parsed).toEqual({ server: SERVER, ...ME_TOKEN });
      expect(parsed).toMatchObject({
        allProjects: false,
        projects: [
          { id: "p1", slug: "space-boys", role: "editor" },
          { id: "p2", slug: "moon", role: "editor" },
        ],
      });
      expect(parsed).not.toHaveProperty("projectIds");
      expect(result.stderr).toBe("");
      expectNoToken(result);
    }
  });

  test("--json mit Admin-Token: allProjects und die Projekte mit Rolle", async () => {
    const result = await kiste(["whoami", "--json"], { env });
    expect(JSON.parse(result.stdout)).toMatchObject({
      allProjects: true,
      projects: [{ id: "p1", slug: "space-boys", role: "project_admin" }],
    });
    expectNoToken(result);
  });

  test("--quiet: nichts ausgeben, der Exit-Code sagt es", async () => {
    const result = await kiste(["whoami", "--quiet"], { env });
    expect(result).toMatchObject({ code: 0, stdout: "", stderr: "" });
    const failed = await kiste(["whoami", "--quiet"], {
      env: { ...env, KISTE_TOKEN: "x" },
      fetch: stubServer({ validToken: TOKEN }).fetch,
    });
    expect(failed.code).toBe(1);
    expect(failed.stderr).toContain("rejected");
  });

  test("ohne Anmeldung: Exit 1 mit Hinweis auf login, auch als JSON", async () => {
    const human = await kiste(["whoami"]);
    expect(human).toMatchObject({ code: 1, stdout: "" });
    expect(human.stderr).toBe(
      'kiste: No server configured. Run "kiste login <url>", or set KISTE_SERVER and KISTE_TOKEN.\n',
    );
    const machine = await kiste(["whoami", "--json"], { env: { KISTE_SERVER: SERVER } });
    expect(machine.code).toBe(1);
    expect(JSON.parse(machine.stdout)).toEqual({
      error: {
        code: "not_logged_in",
        message: `Not logged in to ${SERVER}. Run "kiste login ${SERVER}", or set KISTE_TOKEN.`,
      },
    });
    expect(machine.stderr).toBe("");
  });

  test("der Server lehnt das Token ab (401): Exit 1, Token nicht in der Ausgabe", async () => {
    const { fetch } = stubServer({ validToken: "ein-anderes-token" });
    for (const argv of [["whoami"], ["whoami", "--json"]]) {
      const result = await kiste(argv, { env, fetch });
      expect(result.code).toBe(1);
      expect(result.stdout + result.stderr).toContain("rejected the token");
      expectNoToken(result);
    }
    const machine = await kiste(["whoami", "--json"], { env, fetch });
    expect(JSON.parse(machine.stdout).error.code).toBe("unauthorized");
  });

  test.each([
    [403, "forbidden"],
    [500, "server"],
  ])("Antwort %i wird ein Fehler mit Code %s", async (status, code) => {
    const { fetch } = stubFetch({
      "GET /api/v1/auth/me": () =>
        json({ error: { code: "x", message: "Meldung des Servers" } }, status),
    });
    const result = await kiste(["whoami", "--json"], { env, fetch });
    expect(result.code).toBe(1);
    const { error } = JSON.parse(result.stdout);
    expect(error.code).toBe(code);
    expect(error.message).toContain("Meldung des Servers");
  });

  test("Server nicht erreichbar: Exit 1 mit dem Grund", async () => {
    const fetch: typeof globalThis.fetch = async () => {
      throw new TypeError("fetch failed", {
        cause: Object.assign(new Error("connect ECONNREFUSED 127.0.0.1:1"), {
          code: "ECONNREFUSED",
        }),
      });
    };
    const result = await kiste(["whoami"], { env, fetch });
    expect(result.code).toBe(1);
    expect(result.stderr).toBe(`kiste: Cannot connect to ${SERVER} (ECONNREFUSED)\n`);
  });

  // Der schlimmste Fall: Ein Fehler von `fetch` oder aus einer Bibliothek enthält das Token (Header, URL, Body).
  describe("das Token bleibt auch in Fehlermeldungen draußen", () => {
    for (const [name, make] of LEAKING_ERRORS) {
      test.each([[[]], [["--json"]]])(`${name} %j`, async (extra) => {
        const fetch: typeof globalThis.fetch = async () => {
          throw make();
        };
        const result = await kiste(["whoami", ...extra], { env, fetch });
        expect(result.code).toBe(1);
        expectNoToken(result);
        expect(result.stdout + result.stderr).toMatch(/\S/);
      });
    }

    test("auch ein Token aus der gespeicherten Anmeldung", async () => {
      const dir = tempDir();
      await saveConfig(join(dir, "kiste", "config.json"), { server: SERVER, token: TOKEN });
      const fetch: typeof globalThis.fetch = async () => {
        throw new Error(`Bearer ${TOKEN}`);
      };
      const result = await kiste(["whoami", "--json"], { dir, fetch });
      expect(result.code).toBe(1);
      expectNoToken(result);
    });

    test("auch eine Serverantwort, die das Token zurückschickt", async () => {
      const { fetch } = stubFetch({
        "GET /api/v1/auth/me": () => json({ error: { code: "x", message: `Echo: ${TOKEN}` } }, 500),
      });
      const result = await kiste(["whoami"], { env, fetch });
      expect(result.code).toBe(1);
      expectNoToken(result);
    });
  });
});

describe("Server und Token", () => {
  const saved = async (server: string, token: string) => {
    const dir = tempDir();
    await saveConfig(join(dir, "kiste", "config.json"), { server, token });
    return dir;
  };

  test("--server geht vor KISTE_SERVER, das vor der gespeicherten Anmeldung", async () => {
    const dir = await saved("http://gespeichert.test", "gespeichert-token-0123456789");
    const asked = async (argv: string[], envServer?: string) => {
      const { fetch, seen } = stubServer();
      await kiste(argv, { dir, fetch, env: { KISTE_TOKEN: TOKEN, KISTE_SERVER: envServer } });
      return seen[0]?.url;
    };
    expect(await asked(["whoami"])).toBe("http://gespeichert.test/api/v1/auth/me");
    expect(await asked(["whoami"], "http://env.test")).toBe("http://env.test/api/v1/auth/me");
    expect(await asked(["--server", "http://flag.test/", "whoami"], "http://env.test")).toBe(
      "http://flag.test/api/v1/auth/me",
    );
  });

  test("KISTE_TOKEN geht vor dem gespeicherten Token", async () => {
    const dir = await saved(SERVER, "gespeichert-token-0123456789");
    const { fetch, seen } = stubServer();
    await kiste(["whoami"], { dir, fetch, env: { KISTE_TOKEN: TOKEN } });
    expect(seen[0]?.authorization).toBe(`Bearer ${TOKEN}`);
  });

  test("ein Zeilenumbruch am Ende von KISTE_TOKEN stört nicht", async () => {
    const { fetch, seen } = stubServer();
    const result = await kiste(["whoami"], { env: { ...env, KISTE_TOKEN: `${TOKEN}\n` }, fetch });
    expect(result.code).toBe(0);
    expect(seen[0]?.authorization).toBe(`Bearer ${TOKEN}`);
  });

  test("das gespeicherte Token geht nur an den Server, für den es gespeichert wurde", async () => {
    const stored = "gespeichert-token-0123456789";
    const dir = await saved(SERVER, stored);
    const { fetch, seen } = stubServer();
    // Gleicher Server, andere Schreibweise: wird verwendet.
    expect((await kiste(["--server", `${SERVER}/`, "whoami"], { dir, fetch })).code).toBe(0);
    expect(seen[0]?.authorization).toBe(`Bearer ${stored}`);
    // Anderer Server (vertippt, oder untergeschoben): kein Request, das Token bleibt zu Hause.
    const other = await kiste(["--server", "http://fremd.test", "whoami", "--json"], {
      dir,
      fetch,
    });
    expect(other.code).toBe(1);
    expect(JSON.parse(other.stdout).error.code).toBe("not_logged_in");
    expect(seen).toHaveLength(1);
    expect(other.stdout + other.stderr).not.toContain(stored);
  });

  test("ungültige Serveradresse: Aufruffehler, Exit 2", async () => {
    for (const argv of [
      ["--server", "kiste.example.com", "whoami"],
      ["--server", "", "whoami"],
    ]) {
      const result = await kiste(argv, { env });
      expect(result.code).toBe(2);
      expect(result.stderr).toContain("--server is not a valid server URL");
    }
    const fromEnv = await kiste(["whoami"], {
      env: { KISTE_SERVER: "ftp://x", KISTE_TOKEN: TOKEN },
    });
    expect(fromEnv.code).toBe(2);
    expect(fromEnv.stderr).toContain("KISTE_SERVER is not a valid server URL");
  });

  test("eine kaputte Konfigurationsdatei ist ein Fehler (Exit 1), der den Inhalt nicht nennt", async () => {
    const dir = tempDir();
    const file = join(dir, "kiste", "config.json");
    await saveConfig(file, { server: SERVER, token: TOKEN });
    writeFileSync(file, `{"server":"${SERVER}","token":"${TOKEN}",`);
    const result = await kiste(["whoami"], { dir });
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("is not valid JSON");
    expectNoToken(result);
  });
});

describe("Aufruffehler (Exit 2)", () => {
  test.each([
    [[], "No command given"],
    [["gibt-es-nicht"], 'Unknown command "gibt-es-nicht"'],
    [["whoami", "--gibt-es-nicht"], "Unknown option '--gibt-es-nicht'"],
    [["whoami", "-x"], "Unknown option '-x'"],
    [["whoami", "--server"], "argument missing"],
    [["whoami", "--json=nein"], "does not take an argument"],
    [["whoami", "zuviel"], "whoami takes no arguments"],
    [["login", "http://a.test", "zuviel"], "login takes at most one argument"],
    [["login", "kein-server"], "is not a valid server URL"],
  ])("kiste %j", async (argv, message) => {
    const result = await kiste(argv, { env });
    expect(result.code).toBe(2);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain(message);
  });

  test("eine Option vor dem Befehl: Hinweis, dass Optionen eines Befehls hinter seinen Namen gehören", async () => {
    // `--project foo upload`: `--project` ist vor dem Namen unbekannt, `foo` gälte als Befehl.
    for (const argv of [
      ["--project", "foo", "upload"],
      ["--project", "foo", "whoami"],
    ]) {
      const result = await kiste(argv, { env });
      expect(result.code).toBe(2);
      expect(result.stderr).toBe(
        'kiste: Unknown command "foo". If --project is an option of a command, put it after the command name. Run "kiste --help" for usage.\n',
      );
    }
    // Hinter dem Befehl ist es ein gewöhnlicher Aufruffehler.
    expect((await kiste(["whoami", "--project", "foo"], { env })).stderr).toContain(
      "Unknown option '--project'",
    );
    // Ohne unbekannte Option davor kein Hinweis.
    expect((await kiste(["foo", "--project"], { env })).stderr).toBe(
      'kiste: Unknown command "foo". Run "kiste --help" for usage.\n',
    );
    // Globale Optionen vor dem Befehl sind in Ordnung und kein Anlass für den Hinweis.
    expect((await kiste(["--json", "foo"], { env })).stdout).not.toContain("put it after");
  });

  test("mit --json auch der Aufruffehler als JSON", async () => {
    const result = await kiste(["--json", "gibt-es-nicht"], { env });
    expect(result.code).toBe(2);
    expect(JSON.parse(result.stdout)).toEqual({
      error: {
        code: "usage",
        message: 'Unknown command "gibt-es-nicht". Run "kiste --help" for usage.',
      },
    });
    expect(result.stderr).toBe("");
    const unknownOption = await kiste(["whoami", "--json", "--gibt-es-nicht"], { env });
    expect(unknownOption.code).toBe(2);
    expect(JSON.parse(unknownOption.stdout).error.code).toBe("usage");
  });

  test("nach -- sind alle Argumente Argumente, keine Optionen", async () => {
    const result = await kiste(["--", "whoami", "--json"], { env });
    expect(result.code).toBe(2);
    expect(result.stderr).toContain("whoami takes no arguments");
  });
});

describe("Hilfe", () => {
  test("--help und -h: Exit 0, Befehle und Optionen auf stdout", async () => {
    for (const argv of [["--help"], ["-h"], ["whoami", "--help"], ["gibt-es-nicht", "--help"]]) {
      const result = await kiste(argv, { env });
      expect(result.code).toBe(0);
      expect(result.stderr).toBe("");
    }
    const root = await kiste(["--help"]);
    expect(root.stdout).toContain("login [url]");
    expect(root.stdout).toContain("whoami");
    expect(root.stdout).toContain("a command's own options go after its name");
    for (const option of [
      "--server",
      "--json",
      "--quiet",
      "--version",
      "Exit codes: 0 ok, 1 error, 2 wrong usage",
    ]) {
      expect(root.stdout).toContain(option);
    }
    expect((await kiste(["login", "--help"])).stdout).toContain(
      "Usage: kiste [options] login [url]",
    );
    for (const command of ["push", "pull", "search", "show", "status", "update"]) {
      expect(root.stdout).toMatch(new RegExp(`^  ${command} `, "m"));
    }
  });

  test("push --help nennt Ziele und Optionen; pull und status ersetzen das globale --version durch ihr eigenes", async () => {
    const push = (await kiste(["push", "--help"])).stdout;
    for (const option of [
      "--asset",
      "--new",
      "--description <text|@file>",
      "--tag <name>",
      "--rendition",
      "--idempotency-key",
      "kiste set add",
    ]) {
      expect(push).toContain(option);
    }
    for (const command of ["pull", "status"]) {
      const help = (await kiste([command, "--help"])).stdout;
      expect(help).toContain("--version <n>");
      expect(help).not.toContain("Print the CLI version");
      expect(help).toContain("Global options:");
    }
    // Wo es kein eigenes gibt, bleibt das globale.
    expect((await kiste(["search", "--help"])).stdout).toContain("Print the CLI version");
  });
});

describe("--version", () => {
  test("ohne Server nur die Version der CLI", async () => {
    const { fetch, seen } = stubServer();
    const result = await kiste(["--version"], { fetch });
    expect(result).toMatchObject({ code: 0, stdout: `kiste ${CLI_VERSION}\n`, stderr: "" });
    expect(seen).toEqual([]);
  });

  test("gleiche Version wie der Server: keine Warnung", async () => {
    const result = await kiste(["--version"], {
      env,
      fetch: stubServer({ version: CLI_VERSION }).fetch,
    });
    expect(result).toMatchObject({
      code: 0,
      stdout: `kiste ${CLI_VERSION}\nserver ${CLI_VERSION} (${SERVER})\n`,
      stderr: "",
    });
  });

  test("abweichende Version: Warnung auf stderr, Exit 0", async () => {
    const result = await kiste(["--version"], {
      env,
      fetch: stubServer({ version: "9.9.9" }).fetch,
    });
    expect(result.code).toBe(0);
    expect(result.stdout).toBe(`kiste ${CLI_VERSION}\nserver 9.9.9 (${SERVER})\n`);
    expect(result.stderr).toBe(
      `warning: The CLI (${CLI_VERSION}) and the server (9.9.9) have different versions. Download the matching CLI from ${SERVER}/cli/kiste.mjs.\n`,
    );
  });

  test("--json: Version, Server und Warnungen im Dokument, stderr leer", async () => {
    const result = await kiste(["--version", "--json"], {
      env,
      fetch: stubServer({ version: "9.9.9" }).fetch,
    });
    expect(result.code).toBe(0);
    expect(result.stderr).toBe("");
    expect(JSON.parse(result.stdout)).toEqual({
      version: CLI_VERSION,
      server: { url: SERVER, version: "9.9.9" },
      warnings: [expect.stringContaining("different versions")],
    });
  });

  test("Server nicht erreichbar: Warnung statt Fehler, kein Token im Spiel", async () => {
    const fetch: typeof globalThis.fetch = async () => {
      throw new TypeError("fetch failed", {
        cause: Object.assign(new Error("x"), { code: "ENOTFOUND" }),
      });
    };
    const result = await kiste(["--version"], { env, fetch });
    expect(result.code).toBe(0);
    expect(result.stdout).toBe(`kiste ${CLI_VERSION}\n`);
    expect(result.stderr).toContain("Could not check the server version: Cannot connect");
    const machine = await kiste(["--version", "--json"], { env, fetch });
    expect(JSON.parse(machine.stdout)).toMatchObject({ server: { url: SERVER, version: null } });
    expectNoToken(machine);
  });

  test("--quiet unterdrückt die Warnung, ein ungültiger --server bleibt ein Aufruffehler", async () => {
    const quiet = await kiste(["--version", "--quiet"], {
      env,
      fetch: stubServer({ version: "9.9.9" }).fetch,
    });
    expect(quiet).toMatchObject({ code: 0, stdout: "", stderr: "" });
    const bad = await kiste(["--version", "--server", "nope"], { env });
    expect(bad.code).toBe(2);
  });

  test("eine kaputte Konfigurationsdatei verhindert die Anzeige der Version nicht", async () => {
    const dir = tempDir();
    const file = join(dir, "kiste", "config.json");
    await saveConfig(file, { server: SERVER, token: TOKEN });
    writeFileSync(file, "{kaputt");
    const result = await kiste(["--version"], { dir });
    expect(result.code).toBe(0);
    expect(result.stdout).toBe(`kiste ${CLI_VERSION}\n`);
    expect(result.stderr).toContain("warning:");
  });
});

describe("login", () => {
  test("liest das Token von stdin, prüft es, speichert Server und Token (Datei 0600, Verzeichnis 0700)", async () => {
    const { fetch, seen } = stubServer({ me: ME_TOKEN, validToken: TOKEN });
    const result = await kiste(["login", `${SERVER}/`], { fetch, stdin: `${TOKEN}\n` });
    expect(result.code).toBe(0);
    expect(result.stdout).toContain(`Logged in to ${SERVER}`);
    expect(result.stdout).toContain("User: Bot (@bot)");
    expect(result.stdout).toContain(`Saved to ${result.configFile}`);
    expect(result.stderr).toBe("");
    expectNoToken(result);
    expect(seen.map((s) => s.authorization)).toEqual([`Bearer ${TOKEN}`]);
    expect(JSON.parse(readFileSync(result.configFile, "utf8"))).toEqual({
      server: SERVER,
      token: TOKEN,
    });
    if (posix) {
      expect(statSync(result.configFile).mode & 0o777).toBe(0o600);
      expect(statSync(dirname(result.configFile)).mode & 0o777).toBe(0o700);
    }
  });

  test("danach genügt `kiste whoami` ohne Umgebungsvariablen", async () => {
    const dir = tempDir();
    const { fetch, seen } = stubServer({ validToken: TOKEN });
    await kiste(["login", SERVER], { dir, fetch, stdin: TOKEN });
    const result = await kiste(["whoami"], { dir, fetch });
    expect(result.code).toBe(0);
    expect(result.stdout).toContain(`Server:   ${SERVER}`);
    expect(seen.at(-1)?.authorization).toBe(`Bearer ${TOKEN}`);
  });

  test("--json: Ergebnis ohne Token, auch mit Token-Angaben des Servers", async () => {
    const result = await kiste(["login", SERVER, "--json"], {
      fetch: stubServer({ me: ME_TOKEN }).fetch,
      stdin: TOKEN,
    });
    expect(result.code).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({
      server: SERVER,
      configPath: result.configFile,
      ...ME_TOKEN,
    });
    expectNoToken(result);
  });

  test("falsches Token: Exit 1, nichts gespeichert, eine vorhandene Anmeldung bleibt", async () => {
    const dir = tempDir();
    const { fetch } = stubServer({ validToken: TOKEN });
    const rejected = await kiste(["login", SERVER], {
      dir,
      fetch,
      stdin: "falsches-token-0123456789",
    });
    expect(rejected.code).toBe(1);
    expect(rejected.stderr).toBe(
      "kiste: The server rejected the token (HTTP 401). Check it and try again.\n",
    );
    expectNoToken(rejected, "falsches-token-0123456789");
    expect(existsSync(rejected.configFile)).toBe(false);

    await kiste(["login", SERVER], { dir, fetch, stdin: TOKEN });
    await kiste(["login", SERVER], { dir, fetch, stdin: "falsches-token-0123456789" });
    expect(JSON.parse(readFileSync(rejected.configFile, "utf8")).token).toBe(TOKEN);
  });

  // `ctx.out.addSecret(token)` in login.ts ist die einzige Stelle, die ein eben eingegebenes Token vermerkt; ohne sie
  // steht es in diesen Fehlern. (Weder 401 noch ein Netzfehler ohne Token im Text prüfen das.)
  describe("das Token bleibt auch bei Fehlern des Anmeldens draußen", () => {
    for (const [name, make] of LEAKING_ERRORS) {
      test.each([[[]], [["--json"]]])(`${name} %j`, async (extra) => {
        const fetch: typeof globalThis.fetch = async () => {
          throw make();
        };
        const result = await kiste(["login", SERVER, ...extra], { fetch, stdin: `${TOKEN}\n` });
        expect(result.code).toBe(1);
        expectNoToken(result);
        expect(result.stdout + result.stderr).toMatch(/\S/);
        expect(existsSync(result.configFile)).toBe(false);
      });
    }

    test("auch eine Serverantwort, die das Token zurückschickt", async () => {
      const { fetch } = stubFetch({
        "GET /api/v1/auth/me": () => json({ error: { code: "x", message: `Echo: ${TOKEN}` } }, 500),
      });
      for (const extra of [[], ["--json"]]) {
        const result = await kiste(["login", SERVER, ...extra], { fetch, stdin: TOKEN });
        expect(result.code).toBe(1);
        expectNoToken(result);
        expect(result.stdout + result.stderr).toContain("Echo:");
      }
    });
  });

  test("ohne Adresse gelten --server, KISTE_SERVER und die gespeicherte Anmeldung; sonst Aufruffehler", async () => {
    const dir = tempDir();
    const { fetch, seen } = stubServer();
    expect(
      (await kiste(["login", "--server", "http://a.test"], { dir, fetch, stdin: TOKEN })).code,
    ).toBe(0);
    expect(JSON.parse(readFileSync(join(dir, "kiste", "config.json"), "utf8")).server).toBe(
      "http://a.test",
    );
    expect((await kiste(["login"], { dir, fetch, stdin: TOKEN })).code).toBe(0);
    expect(seen.map((s) => new URL(s.url).origin)).toEqual(["http://a.test", "http://a.test"]);
    expect(
      (await kiste(["login"], { fetch, stdin: TOKEN, env: { KISTE_SERVER: "http://b.test" } }))
        .code,
    ).toBe(0);
    expect(new URL(seen[2]?.url ?? "").origin).toBe("http://b.test");

    const none = await kiste(["login"], { fetch, stdin: TOKEN });
    expect(none.code).toBe(2);
    expect(none.stderr).toContain("No server given");
    expect(seen).toHaveLength(3);
  });

  test("leere Eingabe: Aufruffehler, kein Request", async () => {
    const { fetch, seen } = stubServer();
    const result = await kiste(["login", SERVER], { fetch, stdin: "\n" });
    expect(result.code).toBe(2);
    expect(result.stderr).toContain("No token given");
    expect(seen).toEqual([]);
  });

  test("Hinweis, wenn KISTE_TOKEN die gespeicherte Anmeldung überdeckt", async () => {
    const result = await kiste(["login", SERVER], {
      env: { KISTE_TOKEN: "anderes-0123456789" },
      stdin: TOKEN,
    });
    expect(result.code).toBe(0);
    expect(result.stderr).toContain("KISTE_SERVER and KISTE_TOKEN take precedence");
    const quiet = await kiste(["login", SERVER, "--quiet"], {
      env: { KISTE_TOKEN: "x" },
      stdin: TOKEN,
    });
    expect(quiet).toMatchObject({ code: 0, stdout: "", stderr: "" });
  });

  test("Speichern scheitert (kein Home): Exit 1, aber nur nach geprüftem Token", async () => {
    const result = await kiste(["login", SERVER], {
      env: { XDG_CONFIG_HOME: undefined, APPDATA: undefined },
      homedir: undefined,
      stdin: TOKEN,
    });
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("Cannot find a directory");
    expectNoToken(result);
  });

  // Unter Windows sperrt `chmod` kein Verzeichnis.
  test.skipIf(!posix)(
    "ein nicht beschreibbares Konfigurationsverzeichnis: Fehler ohne Token",
    async () => {
      const dir = tempDir();
      chmodSync(dir, 0o500);
      try {
        const result = await kiste(["login", SERVER, "--json"], { dir, stdin: TOKEN });
        // Als root (manche CI-Container) ist jedes Verzeichnis beschreibbar.
        if (process.getuid?.() === 0) return;
        expect(result.code).toBe(1);
        expect(JSON.parse(result.stdout).error.code).toBe("config");
        expectNoToken(result);
      } finally {
        chmodSync(dir, 0o700);
      }
    },
  );

  test("am Terminal: Aufforderung auf stderr, Eingabe ohne Echo, Token nirgends zu sehen", async () => {
    const stdin = new PassThrough() as PassThrough & Input;
    stdin.isTTY = true;
    stdin.setRawMode = () => undefined;
    const dir = tempDir();
    const stdout: string[] = [];
    const stderr: string[] = [];
    const { run } = await import("./run.ts");
    const done = run(["login", SERVER], {
      env: configHome(dir),
      stdin,
      stdout: { write: (s) => stdout.push(s) },
      stderr: { write: (s) => stderr.push(s) },
      fetch: stubServer({ validToken: TOKEN }).fetch,
      platform: process.platform,
      homedir: dir,
    });
    stdin.write(`${TOKEN}\r`);
    expect(await done).toBe(0);
    expect(stderr.join("")).toBe(`Token for ${SERVER}: \n`);
    expect(stdout.join("")).not.toContain(TOKEN);
    expect(JSON.parse(readFileSync(join(dir, "kiste", "config.json"), "utf8")).token).toBe(TOKEN);
  });
});

describe("Exit-Codes", () => {
  test("0 ok, 1 Fehler, 2 falsche Benutzung", async () => {
    expect((await kiste(["whoami"], { env })).code).toBe(0);
    expect((await kiste(["whoami"])).code).toBe(1);
    expect((await kiste(["whoamI"])).code).toBe(2);
  });

  test("ein unerwarteter Programmfehler ist Exit 1 mit Meldung, ohne Stacktrace", async () => {
    const fetch: typeof globalThis.fetch = async () => {
      throw "kein Error-Objekt";
    };
    const result = await kiste(["whoami"], { env, fetch });
    expect(result.code).toBe(1);
    expect(result.stderr).not.toContain("    at ");
    expect(result.stderr).toMatch(/^kiste: /);
  });
});
