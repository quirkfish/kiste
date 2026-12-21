import { chmodSync, existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { PassThrough } from "node:stream";
import type { Me } from "@quirkfish/kiste-api";
import { describe, expect, test } from "vitest";
import { type StoredConfig, saveConfig, withLogin } from "./config.ts";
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

/** The token appears neither in stdout nor in stderr. */
function expectNoToken(result: { stdout: string; stderr: string }, token = TOKEN) {
  expect(result.stdout).not.toContain(token);
  expect(result.stderr).not.toContain(token);
}

// Errors from `fetch` or a library that contain the token (header, URL, body): the worst case.
const LEAKING_ERRORS: [string, () => Error][] = [
  ["Error", () => new Error(`request failed: Authorization: Bearer ${TOKEN}`)],
  [
    "TypeError with a cause",
    () => new TypeError("fetch failed", { cause: new Error(`bad header Bearer ${TOKEN}`) }),
  ],
  ["TypeError without a cause", () => new TypeError(`Invalid value ${TOKEN}`)],
  ["SyntaxError", () => new SyntaxError(`Unexpected token in "${TOKEN}"`)],
  [
    "error with a stack",
    () => Object.assign(new Error("x"), { stack: `Error: ${TOKEN}\n    at x` }),
  ],
];

describe("whoami", () => {
  test("shows server, user, login, scopes and projects", async () => {
    const { fetch, seen } = stubServer({ me: ME_TOKEN });
    const result = await kiste(["whoami"], { env, fetch });
    expect(result.code).toBe(0);
    expect(result.stdout).toBe(
      [
        `Server:   ${SERVER}`,
        "User:     Bot (@bot)",
        'Auth:     API token "ci" (kiste_AbCd…)',
        "Scopes:   read",
        "Projects: moonbase (editor), moon (editor)",
        "",
      ].join("\n"),
    );
    expect(result.stderr).toBe("");
    expect(seen).toEqual([
      { method: "GET", url: `${SERVER}/api/v1/auth/me`, authorization: `Bearer ${TOKEN}` },
    ]);
    expectNoToken(result);
  });

  test("admin token: no user", async () => {
    const result = await kiste(["whoami"], { env });
    expect(result.stdout).toContain("User:     none (admin token)");
    expect(result.stdout).toContain("Auth:     admin token");
    expect(result.stdout).toContain("Projects: all (as project_admin)\n");
  });

  test("projects: all (with the role if uniform) only with allProjects, none for an empty list, otherwise slug (role)", async () => {
    const one = [{ id: "p1", slug: "moonbase", role: "viewer" as const }];
    const mixed = [
      { id: "p2", slug: "moon", role: "commenter" as const },
      { id: "p1", slug: "moonbase", role: "editor" as const },
    ];
    for (const [me, expected] of [
      [{ allProjects: true, projects: [] }, "Projects: all"],
      [{ allProjects: true, projects: one }, "Projects: all (as viewer)"],
      [{ allProjects: true, projects: mixed }, "Projects: all"],
      [{ allProjects: false, projects: [] }, "Projects: none (no project role)"],
      [{ allProjects: false, projects: one }, "Projects: moonbase (viewer)"],
    ] as const) {
      const fetch = stubServer({ me: { ...ME_TOKEN, ...me } }).fetch;
      const result = await kiste(["whoami"], { env, fetch });
      expect(result.stdout, JSON.stringify(me)).toContain(`${expected}\n`);
      expectNoToken(result);
    }
  });

  test("a human's token with two roles: slug (role) per project, in the server's order", async () => {
    const me = {
      ...ME_TOKEN,
      user: { id: "u2", handle: "ada", name: "Ada", kind: "human", isAdmin: false },
      projects: [
        { id: "p2", slug: "moon", role: "commenter" },
        { id: "p1", slug: "moonbase", role: "editor" },
      ],
    } satisfies Me;
    const result = await kiste(["whoami"], { env, fetch: stubServer({ me }).fetch });
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("User:     Ada (@ada)\n");
    expect(result.stdout).toContain("Projects: moon (commenter), moonbase (editor)\n");
    expectNoToken(result);
  });

  test("more than eight projects: the first eight, then “and N more”", async () => {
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
    // Exactly eight: no addition.
    const eight = await kiste(["whoami"], {
      env,
      fetch: stubServer({ me: { ...ME_TOKEN, projects: projects.slice(0, 8) } }).fetch,
    });
    expect(eight.stdout).toContain("p-07 (editor)\n");
    expectNoToken(result);
  });

  test("--json: one JSON document with the server's answer, before or after the command", async () => {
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
          { id: "p1", slug: "moonbase", role: "editor" },
          { id: "p2", slug: "moon", role: "editor" },
        ],
      });
      expect(parsed).not.toHaveProperty("projectIds");
      expect(result.stderr).toBe("");
      expectNoToken(result);
    }
  });

  test("--json with the admin token: allProjects and the projects with role", async () => {
    const result = await kiste(["whoami", "--json"], { env });
    expect(JSON.parse(result.stdout)).toMatchObject({
      allProjects: true,
      projects: [{ id: "p1", slug: "moonbase", role: "project_admin" }],
    });
    expectNoToken(result);
  });

  test("--quiet: print nothing, the exit code tells", async () => {
    const result = await kiste(["whoami", "--quiet"], { env });
    expect(result).toMatchObject({ code: 0, stdout: "", stderr: "" });
    const failed = await kiste(["whoami", "--quiet"], {
      env: { ...env, KISTE_TOKEN: "x" },
      fetch: stubServer({ validToken: TOKEN }).fetch,
    });
    expect(failed.code).toBe(1);
    expect(failed.stderr).toContain("rejected");
  });

  test("without a login: exit 1 with a hint to login, also as JSON", async () => {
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
        message: `Not logged in to ${SERVER}. Run "kiste login ${SERVER}", or set KISTE_SERVER and KISTE_TOKEN.`,
      },
    });
    expect(machine.stderr).toBe("");
  });

  test("the server rejects the token (401): exit 1, token not in the output", async () => {
    const { fetch } = stubServer({ validToken: "another-token" });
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
  ])("answer %i becomes an error with code %s", async (status, code) => {
    const { fetch } = stubFetch({
      "GET /api/v1/auth/me": () =>
        json({ error: { code: "x", message: "Message from the server" } }, status),
    });
    const result = await kiste(["whoami", "--json"], { env, fetch });
    expect(result.code).toBe(1);
    const { error } = JSON.parse(result.stdout);
    expect(error.code).toBe(code);
    expect(error.message).toContain("Message from the server");
  });

  test("server unreachable: exit 1 with the reason", async () => {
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

  // The worst case: an error from `fetch` or a library contains the token (header, URL, body).
  describe("the token also stays out of error messages", () => {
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

    test("also a token from the saved login", async () => {
      const dir = tempDir();
      await saveConfig(join(dir, "kiste", "config.json"), withLogin(undefined, SERVER, TOKEN));
      const fetch: typeof globalThis.fetch = async () => {
        throw new Error(`Bearer ${TOKEN}`);
      };
      const result = await kiste(["whoami", "--json"], { dir, fetch });
      expect(result.code).toBe(1);
      expectNoToken(result);
    });

    test("also a server answer that sends the token back", async () => {
      const { fetch } = stubFetch({
        "GET /api/v1/auth/me": () => json({ error: { code: "x", message: `Echo: ${TOKEN}` } }, 500),
      });
      const result = await kiste(["whoami"], { env, fetch });
      expect(result.code).toBe(1);
      expectNoToken(result);
    });
  });
});

describe("server and token", () => {
  const saved = async (server: string, token: string) => {
    const dir = tempDir();
    await saveConfig(join(dir, "kiste", "config.json"), withLogin(undefined, server, token));
    return dir;
  };

  /** Logins for several servers, `current` is the last one. */
  const savedMany = async (logins: [server: string, token: string][]) => {
    const dir = tempDir();
    let config: StoredConfig | undefined;
    for (const [server, token] of logins) config = withLogin(config, server, token);
    await saveConfig(join(dir, "kiste", "config.json"), config as StoredConfig);
    return dir;
  };

  test("--server takes precedence over KISTE_SERVER, which takes precedence over the last login; each gets its own token", async () => {
    const dir = await savedMany([
      ["http://flag.test", "flag-token-0123456789"],
      ["http://env.test", "env-token-0123456789"],
      ["http://saved.test", "saved-token-0123456789"],
    ]);
    const asked = async (argv: string[], envServer?: string) => {
      const { fetch, seen } = stubServer();
      expect((await kiste(argv, { dir, fetch, env: { KISTE_SERVER: envServer } })).code).toBe(0);
      return [seen[0]?.url, seen[0]?.authorization];
    };
    expect(await asked(["whoami"])).toEqual([
      "http://saved.test/api/v1/auth/me",
      "Bearer saved-token-0123456789",
    ]);
    expect(await asked(["whoami"], "http://env.test")).toEqual([
      "http://env.test/api/v1/auth/me",
      "Bearer env-token-0123456789",
    ]);
    expect(await asked(["--server", "http://flag.test/", "whoami"], "http://env.test")).toEqual([
      "http://flag.test/api/v1/auth/me",
      "Bearer flag-token-0123456789",
    ]);
  });

  test("KISTE_TOKEN with KISTE_SERVER takes precedence over the saved token", async () => {
    const dir = await saved(SERVER, "saved-token-0123456789");
    const { fetch, seen } = stubServer();
    await kiste(["whoami"], { dir, fetch, env: { KISTE_SERVER: SERVER, KISTE_TOKEN: TOKEN } });
    expect(seen[0]?.authorization).toBe(`Bearer ${TOKEN}`);
    // The same server written differently in --server is still KISTE_SERVER.
    await kiste(["--server", `${SERVER}/`, "whoami"], {
      dir,
      fetch,
      env: { KISTE_SERVER: SERVER, KISTE_TOKEN: TOKEN },
    });
    expect(seen[1]?.authorization).toBe(`Bearer ${TOKEN}`);
  });

  test("KISTE_TOKEN without KISTE_SERVER: refused without a request, even with a saved login or --server", async () => {
    const dir = await saved(SERVER, "saved-token-0123456789");
    const { fetch, seen } = stubServer();
    for (const argv of [
      ["whoami", "--json"],
      ["--server", SERVER, "whoami", "--json"],
    ]) {
      const result = await kiste(argv, { dir, fetch, env: { KISTE_TOKEN: TOKEN } });
      expect(result.code).toBe(1);
      expect(JSON.parse(result.stdout).error).toMatchObject({
        code: "token_without_server",
        message: expect.stringContaining("KISTE_TOKEN is set, but KISTE_SERVER is not"),
      });
      expectNoToken(result);
    }
    expect(seen).toEqual([]);
  });

  test("KISTE_TOKEN never goes to a --server other than KISTE_SERVER", async () => {
    const { fetch, seen } = stubServer();
    const result = await kiste(["--server", "http://other.test", "whoami"], {
      fetch,
      env: { KISTE_SERVER: SERVER, KISTE_TOKEN: TOKEN },
    });
    expect(result.code).toBe(1);
    expect(result.stderr).toBe(
      `kiste: KISTE_TOKEN is only sent to KISTE_SERVER (${SERVER}), but --server names http://other.test. Set KISTE_SERVER to that server, or unset KISTE_TOKEN to use the saved login for it.\n`,
    );
    expect(seen).toEqual([]);
    expectNoToken(result);
  });

  test("a login file in the old format (one server and token) still works for its server", async () => {
    const dir = tempDir();
    const file = join(dir, "kiste", "config.json");
    await saveConfig(file, withLogin(undefined, SERVER, TOKEN));
    writeFileSync(file, JSON.stringify({ server: `${SERVER}/`, token: TOKEN }));
    const { fetch, seen } = stubServer({ validToken: TOKEN });
    expect((await kiste(["whoami"], { dir, fetch })).code).toBe(0);
    expect(seen[0]?.authorization).toBe(`Bearer ${TOKEN}`);
    // Another server does not get it; a new login writes the new format and keeps the old login.
    expect((await kiste(["--server", "http://other.test", "whoami"], { dir, fetch })).code).toBe(1);
    expect(seen).toHaveLength(1);
    await kiste(["login", "http://other.test"], { dir, fetch, stdin: TOKEN });
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({
      current: "http://other.test",
      servers: { [SERVER]: { token: TOKEN }, "http://other.test": { token: TOKEN } },
    });
  });

  test("a login file in the old format without a server: its token is not used, the message says to log in again", async () => {
    const dir = tempDir();
    const file = join(dir, "kiste", "config.json");
    await saveConfig(file, withLogin(undefined, SERVER, TOKEN));
    writeFileSync(file, JSON.stringify({ token: TOKEN }));
    const { fetch, seen } = stubServer();
    const result = await kiste(["whoami"], { dir, fetch, env: { KISTE_SERVER: SERVER } });
    expect(result.code).toBe(1);
    expect(result.stderr).toBe(
      `kiste: The saved login in ${file} does not say which server it is for, so its token is not used. Run "kiste login ${SERVER}" again.\n`,
    );
    expect(seen).toEqual([]);
    expectNoToken(result);
  });

  test("a trailing line break in KISTE_TOKEN does no harm", async () => {
    const { fetch, seen } = stubServer();
    const result = await kiste(["whoami"], { env: { ...env, KISTE_TOKEN: `${TOKEN}\n` }, fetch });
    expect(result.code).toBe(0);
    expect(seen[0]?.authorization).toBe(`Bearer ${TOKEN}`);
  });

  test("the saved token goes only to the server it was saved for", async () => {
    const stored = "saved-token-0123456789";
    const dir = await saved(SERVER, stored);
    const { fetch, seen } = stubServer();
    // The same server, written differently: it is used.
    expect((await kiste(["--server", `${SERVER}/`, "whoami"], { dir, fetch })).code).toBe(0);
    expect(seen[0]?.authorization).toBe(`Bearer ${stored}`);
    // Another server (mistyped, or slipped in): no request, the token stays at home.
    const other = await kiste(["--server", "http://other.test", "whoami", "--json"], {
      dir,
      fetch,
    });
    expect(other.code).toBe(1);
    expect(JSON.parse(other.stdout).error.code).toBe("not_logged_in");
    expect(seen).toHaveLength(1);
    expect(other.stdout + other.stderr).not.toContain(stored);
  });

  test("invalid server URL: usage error, exit 2", async () => {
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

  test("a broken config file is an error (exit 1) that does not quote the content", async () => {
    const dir = tempDir();
    const file = join(dir, "kiste", "config.json");
    await saveConfig(file, withLogin(undefined, SERVER, TOKEN));
    writeFileSync(file, `{"server":"${SERVER}","token":"${TOKEN}",`);
    const result = await kiste(["whoami"], { dir });
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("is not valid JSON");
    expectNoToken(result);
  });
});

describe("usage errors (exit 2)", () => {
  test.each([
    [[], "No command given"],
    [["does-not-exist"], 'Unknown command "does-not-exist"'],
    [["whoami", "--does-not-exist"], "Unknown option '--does-not-exist'"],
    [["whoami", "-x"], "Unknown option '-x'"],
    [["whoami", "--server"], "argument missing"],
    [["whoami", "--json=no"], "does not take an argument"],
    [["whoami", "extra"], "whoami takes no arguments"],
    [["login", "http://a.test", "extra"], "login takes at most one argument"],
    [["login", "not-a-server"], "is not a valid server URL"],
  ])("kiste %j", async (argv, message) => {
    const result = await kiste(argv, { env });
    expect(result.code).toBe(2);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain(message);
  });

  test("an option before the command: hint that a command's options go after its name", async () => {
    // `--project foo upload`: `--project` is unknown before the name, `foo` would count as the command.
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
    // After the command it is an ordinary usage error.
    expect((await kiste(["whoami", "--project", "foo"], { env })).stderr).toContain(
      "Unknown option '--project'",
    );
    // Without an unknown option before it, no hint.
    expect((await kiste(["foo", "--project"], { env })).stderr).toBe(
      'kiste: Unknown command "foo". Run "kiste --help" for usage.\n',
    );
    // Global options before the command are fine and no reason for the hint.
    expect((await kiste(["--json", "foo"], { env })).stdout).not.toContain("put it after");
  });

  test("with --json the usage error is JSON too", async () => {
    const result = await kiste(["--json", "does-not-exist"], { env });
    expect(result.code).toBe(2);
    expect(JSON.parse(result.stdout)).toEqual({
      error: {
        code: "usage",
        message: 'Unknown command "does-not-exist". Run "kiste --help" for usage.',
      },
    });
    expect(result.stderr).toBe("");
    const unknownOption = await kiste(["whoami", "--json", "--does-not-exist"], { env });
    expect(unknownOption.code).toBe(2);
    expect(JSON.parse(unknownOption.stdout).error.code).toBe("usage");
  });

  test("after -- all arguments are arguments, not options", async () => {
    const result = await kiste(["--", "whoami", "--json"], { env });
    expect(result.code).toBe(2);
    expect(result.stderr).toContain("whoami takes no arguments");
  });
});

describe("help", () => {
  test("--help and -h: exit 0, commands and options on stdout", async () => {
    for (const argv of [["--help"], ["-h"], ["whoami", "--help"], ["does-not-exist", "--help"]]) {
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

  test("push --help names targets and options; pull and status replace the global --version with their own", async () => {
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
    // Where there is no own one, the global one stays.
    expect((await kiste(["search", "--help"])).stdout).toContain("Print the CLI version");
  });
});

describe("--version", () => {
  test("without a server only the CLI version", async () => {
    const { fetch, seen } = stubServer();
    const result = await kiste(["--version"], { fetch });
    expect(result).toMatchObject({ code: 0, stdout: `kiste ${CLI_VERSION}\n`, stderr: "" });
    expect(seen).toEqual([]);
  });

  test("same version as the server: no warning", async () => {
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

  test("different version: warning on stderr, exit 0", async () => {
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

  test("--json: version, server and warnings in the document, stderr empty", async () => {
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

  test("server unreachable: a warning instead of an error, no token involved", async () => {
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

  test("--quiet suppresses the warning, an invalid --server stays a usage error", async () => {
    const quiet = await kiste(["--version", "--quiet"], {
      env,
      fetch: stubServer({ version: "9.9.9" }).fetch,
    });
    expect(quiet).toMatchObject({ code: 0, stdout: "", stderr: "" });
    const bad = await kiste(["--version", "--server", "nope"], { env });
    expect(bad.code).toBe(2);
  });

  test("a broken config file does not prevent showing the version", async () => {
    const dir = tempDir();
    const file = join(dir, "kiste", "config.json");
    await saveConfig(file, withLogin(undefined, SERVER, TOKEN));
    writeFileSync(file, "{broken");
    const result = await kiste(["--version"], { dir });
    expect(result.code).toBe(0);
    expect(result.stdout).toBe(`kiste ${CLI_VERSION}\n`);
    expect(result.stderr).toContain("warning:");
  });
});

describe("login", () => {
  test("reads the token from stdin, checks it, saves server and token (file 0600, directory 0700)", async () => {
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
      current: SERVER,
      servers: { [SERVER]: { token: TOKEN } },
    });
    if (posix) {
      expect(statSync(result.configFile).mode & 0o777).toBe(0o600);
      expect(statSync(dirname(result.configFile)).mode & 0o777).toBe(0o700);
    }
  });

  test("afterwards `kiste whoami` works without environment variables", async () => {
    const dir = tempDir();
    const { fetch, seen } = stubServer({ validToken: TOKEN });
    await kiste(["login", SERVER], { dir, fetch, stdin: TOKEN });
    const result = await kiste(["whoami"], { dir, fetch });
    expect(result.code).toBe(0);
    expect(result.stdout).toContain(`Server:   ${SERVER}`);
    expect(seen.at(-1)?.authorization).toBe(`Bearer ${TOKEN}`);
  });

  test("--json: result without the token, even with token details from the server", async () => {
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

  test("wrong token: exit 1, nothing saved, an existing login stays", async () => {
    const dir = tempDir();
    const { fetch } = stubServer({ validToken: TOKEN });
    const rejected = await kiste(["login", SERVER], {
      dir,
      fetch,
      stdin: "wrong-token-0123456789",
    });
    expect(rejected.code).toBe(1);
    expect(rejected.stderr).toBe(
      "kiste: The server rejected the token (HTTP 401). Check it and try again.\n",
    );
    expectNoToken(rejected, "wrong-token-0123456789");
    expect(existsSync(rejected.configFile)).toBe(false);

    await kiste(["login", SERVER], { dir, fetch, stdin: TOKEN });
    await kiste(["login", SERVER], { dir, fetch, stdin: "wrong-token-0123456789" });
    expect(JSON.parse(readFileSync(rejected.configFile, "utf8")).servers[SERVER].token).toBe(TOKEN);
  });

  // `ctx.out.addSecret(token)` in login.ts is the only place that registers a token just entered; without it the token
  // appears in these errors. (Neither a 401 nor a network error without the token in its text checks this.)
  describe("the token also stays out of login errors", () => {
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

    test("also a server answer that sends the token back", async () => {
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

  test("without a URL, --server, KISTE_SERVER and the saved login apply; otherwise a usage error", async () => {
    const dir = tempDir();
    const { fetch, seen } = stubServer();
    expect(
      (await kiste(["login", "--server", "http://a.test"], { dir, fetch, stdin: TOKEN })).code,
    ).toBe(0);
    expect(JSON.parse(readFileSync(join(dir, "kiste", "config.json"), "utf8")).current).toBe(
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

  test("a broken config file is replaced (its error message sends the user to login)", async () => {
    const dir = tempDir();
    const file = join(dir, "kiste", "config.json");
    await saveConfig(file, withLogin(undefined, SERVER, TOKEN));
    writeFileSync(file, "{broken");
    expect((await kiste(["whoami"], { dir })).stderr).toContain('run "kiste login <url>" again');
    expect((await kiste(["login", SERVER], { dir, stdin: TOKEN })).code).toBe(0);
    expect(JSON.parse(readFileSync(file, "utf8")).servers[SERVER].token).toBe(TOKEN);
  });

  test("empty input: usage error, no request", async () => {
    const { fetch, seen } = stubServer();
    const result = await kiste(["login", SERVER], { fetch, stdin: "\n" });
    expect(result.code).toBe(2);
    expect(result.stderr).toContain("No token given");
    expect(seen).toEqual([]);
  });

  test("hint when KISTE_TOKEN hides the saved login", async () => {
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

  test("saving fails (no home): exit 1, but only after the token was checked", async () => {
    const result = await kiste(["login", SERVER], {
      env: { XDG_CONFIG_HOME: undefined, APPDATA: undefined },
      homedir: undefined,
      stdin: TOKEN,
    });
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("Cannot find a directory");
    expectNoToken(result);
  });

  // On Windows `chmod` does not lock a directory.
  test.skipIf(!posix)(
    "a config directory that is not writable: error without the token",
    async () => {
      const dir = tempDir();
      chmodSync(dir, 0o500);
      try {
        const result = await kiste(["login", SERVER, "--json"], { dir, stdin: TOKEN });
        // As root (some CI containers) every directory is writable.
        if (process.getuid?.() === 0) return;
        expect(result.code).toBe(1);
        expect(JSON.parse(result.stdout).error.code).toBe("config");
        expectNoToken(result);
      } finally {
        chmodSync(dir, 0o700);
      }
    },
  );

  test("on a terminal: prompt on stderr, input without echo, token nowhere to be seen", async () => {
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
    expect(
      JSON.parse(readFileSync(join(dir, "kiste", "config.json"), "utf8")).servers[SERVER].token,
    ).toBe(TOKEN);
  });
});

describe("exit codes", () => {
  test("0 ok, 1 error, 2 wrong usage", async () => {
    expect((await kiste(["whoami"], { env })).code).toBe(0);
    expect((await kiste(["whoami"])).code).toBe(1);
    expect((await kiste(["whoamI"])).code).toBe(2);
  });

  test("an unexpected bug is exit 1 with a message, without a stack trace", async () => {
    const fetch: typeof globalThis.fetch = async () => {
      throw "not an Error object";
    };
    const result = await kiste(["whoami"], { env, fetch });
    expect(result.code).toBe(1);
    expect(result.stderr).not.toContain("    at ");
    expect(result.stderr).toMatch(/^kiste: /);
  });
});
