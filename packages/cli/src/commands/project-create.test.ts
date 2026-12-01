import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { PROJECT_COLORS } from "@kiste/core";
import { describe, expect, test } from "vitest";
import { json, kiste, type Recorded, recordingFetch, SERVER, TOKEN, tempDir } from "../testing.ts";

const env = { KISTE_SERVER: SERVER, KISTE_TOKEN: TOKEN };
const CREATE = "/api/v1/projects";

const jsonBody = (request: Recorded | undefined) => JSON.parse(request?.body.toString() || "null");

/** The project as the server returns it after creation; without a color in the body it assigns `amber`, here the next free one. */
const projectOf = (body: {
  name: string;
  slug?: string;
  description?: string;
  color?: string;
}) => ({
  id: "p2",
  slug: body.slug ?? "moon-base",
  name: body.name,
  description: body.description ?? "",
  color: body.color ?? "teal",
  archivedAt: null,
  createdAt: "2026-11-04T10:00:00.000Z",
  updatedAt: "2026-11-04T10:00:00.000Z",
  role: "editor",
});

/** A server that creates what the request names; with `reject` it answers with an error instead. */
function createServer(reject?: Response) {
  return recordingFetch({
    [`POST ${CREATE}`]: (request) =>
      reject ? reject.clone() : json(projectOf(jsonBody(request)), 201),
  });
}

describe("project create", () => {
  test("creates with name, slug and description in one request with an Idempotency-Key; the output names the next step", async () => {
    const { fetch, requests } = createServer();
    const result = await kiste(
      [
        "project",
        "create",
        "Moon Base",
        "--slug",
        "moon",
        "--description",
        "Everything for the moon",
      ],
      { env, fetch },
    );
    expect(result.code).toBe(0);
    expect(result.stderr).toBe("");
    expect(result.stdout).toBe(
      [
        "Created project moon (Moon Base)",
        "Description: Everything for the moon",
        "Upload into it with: kiste push <file> --new moon",
        "Or start a candidate set with: kiste set create moon <name>",
        "",
      ].join("\n"),
    );
    expect(requests.map(jsonBody)).toEqual([
      { name: "Moon Base", slug: "moon", description: "Everything for the moon" },
    ]);
    expect(requests[0]?.headers.get("idempotency-key")).toMatch(/^[0-9a-f]{32}$/);
    expect(requests[0]?.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
  });

  test("--json: the project as the API returns it; --description @file reads the file; a key of one's own goes along", async () => {
    const dir = tempDir();
    writeFileSync(join(dir, "project.md"), "A game\n");
    const { fetch, requests } = createServer();
    const result = await kiste(
      [
        "project",
        "create",
        "Moon Base",
        "--description",
        `@${join(dir, "project.md")}`,
        "--idempotency-key",
        "projekt-1",
        "--json",
      ],
      { env, fetch },
    );
    expect(result.code).toBe(0);
    expect(result.stderr).toBe("");
    expect(JSON.parse(result.stdout)).toEqual(
      projectOf({ name: "Moon Base", description: "A game" }),
    );
    expect(requests.map(jsonBody)).toEqual([{ name: "Moon Base", description: "A game" }]);
    expect(requests[0]?.headers.get("idempotency-key")).toBe("projekt-1");
  });

  test("--color sends the color, --json shows the assigned one; without --color none is sent (ADR 0029)", async () => {
    const { fetch, requests } = createServer();
    const withColor = await kiste(
      ["project", "create", "Moon Base", "--color", "orchid", "--json"],
      {
        env,
        fetch,
      },
    );
    expect(withColor.code, withColor.stderr).toBe(0);
    expect(JSON.parse(withColor.stdout)).toMatchObject({ name: "Moon Base", color: "orchid" });
    // Every color of the palette goes through.
    for (const color of PROJECT_COLORS) {
      const result = await kiste(["project", "create", "Moon Base", "--color", color, "--json"], {
        env,
        fetch,
      });
      expect(result.code, color).toBe(0);
    }
    // Without `--color` the key is missing from the body entirely: a server without colors (before ADR 0029) does not
    // reject it, and the new one assigns the next free one.
    const without = await kiste(["project", "create", "Moon Base", "--json"], { env, fetch });
    expect(JSON.parse(without.stdout).color).toBe("teal");
    expect(requests.map(jsonBody)).toEqual([
      { name: "Moon Base", color: "orchid" },
      ...PROJECT_COLORS.map((color) => ({ name: "Moon Base", color })),
      { name: "Moon Base" },
    ]);
    expect(requests.at(-1)?.body.toString()).not.toContain("color");
  });

  test("slug taken: exit 1 with the existing project, code slug_taken also in --json", async () => {
    const taken = json(
      {
        error: {
          code: "slug_taken",
          message: 'Slug "moonbase" is already taken',
          details: { project: { id: "p1", slug: "moonbase", name: "Moonbase" } },
        },
      },
      409,
    );
    const { fetch, requests } = createServer(taken);
    const result = await kiste(["project", "create", "Moonbase"], { env, fetch });
    expect(result.code).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).toBe(
      "kiste: Project moonbase (Moonbase) already exists: the slug is taken, nothing was created. Work in it (e.g. kiste set create moonbase <name>), or choose another name or --slug.\n",
    );
    // The client does not retry a 409.
    expect(requests).toHaveLength(1);

    // With --json the existing project is data in the error object, as in REST and MCP: an agent reads the slug
    // without parsing the message.
    const machine = await kiste(["project", "create", "Moonbase", "--json"], { env, fetch });
    expect(machine.code).toBe(1);
    expect(JSON.parse(machine.stdout)).toEqual({
      error: {
        code: "slug_taken",
        serverCode: "slug_taken",
        message: expect.stringContaining("Project moonbase"),
        details: { project: { id: "p1", slug: "moonbase", name: "Moonbase" } },
      },
    });
  });

  test("a token that may not create projects: exit 1 with an explanation and serverCode token_not_allowed", async () => {
    const { fetch } = createServer(
      json(
        {
          error: {
            code: "token_not_allowed",
            message: "Not allowed with this API token",
          },
        },
        403,
      ),
    );
    const result = await kiste(["project", "create", "New"], { env, fetch });
    expect(result.code).toBe(1);
    expect(result.stderr).toBe(
      "kiste: This token may not create projects (HTTP 403): only an agent token for all projects can. Ask a human to create the project or to issue such a token.\n",
    );
    const machine = await kiste(["project", "create", "New", "--json"], { env, fetch });
    expect(JSON.parse(machine.stdout).error).toMatchObject({
      code: "forbidden",
      serverCode: "token_not_allowed",
    });
  });

  test("usage errors (exit 2) before anything is sent", async () => {
    const { fetch, requests } = createServer();
    for (const [args, message] of [
      [["project", "create"], "project create takes one argument: the name of the project."],
      [["project", "create", "A", "B"], "project create takes one argument"],
      [["project", "create", " "], "The name of the project must not be empty."],
      [["project", "create", "A", "--slug", "Moon Base"], "--slug must be lowercase letters"],
      [["project", "create", "A", "--slug", "moon--base"], 'not "moon--base"'],
      [["project", "create", "A", "--slug", "x".repeat(65)], "at most 64 characters"],
      [["project", "create", "A", "--idempotency-key", "with spaces"], "--idempotency-key"],
      [
        ["project", "create", "A", "--color", "pink"],
        `--color must be one of ${PROJECT_COLORS.join(", ")}, not "pink".`,
      ],
      [["project", "create", "A", "--color", "AMBER"], 'not "AMBER"'],
      [["project", "create", "A", "--color", ""], 'not ""'],
      [["project"], "project needs a subcommand: create."],
      [["project", "delete", "A"], 'project needs a subcommand: create, not "delete".'],
    ] as const) {
      const result = await kiste([...args], { env, fetch });
      expect(result.code, args.join(" ")).toBe(2);
      expect(result.stderr, args.join(" ")).toContain(message);
    }
    expect(requests).toEqual([]);
  });

  test("help: kiste --help lists the command, kiste project --help names options, token and slug_taken", async () => {
    expect((await kiste(["--help"])).stdout).toContain("project <create> …");
    const help = (await kiste(["project", "--help"])).stdout;
    for (const text of [
      "project create <name> [--slug <slug>] [--description <text|@file>] [--color <color>] [--idempotency-key <key>]",
      // The help names the ten keys, in the order of assignment, and what applies without `--color`.
      "--color <color>",
      `The color of the project in the web UI, one of ${PROJECT_COLORS.join(", ")}`,
      "(default: the first of these no project has, else the least used one)",
      "Only an agent",
      "token for all projects",
      "slug_taken",
      'kiste project create "Moonbase"',
      // The admin token may as well and, for a slug taken by the name, gets a free one (ADR 0020 reserves `slug_taken`
      // for agents); the help promises `slug_taken` only for agent tokens.
      "or the admin token",
      "With an agent token, a taken slug",
      "The admin token instead gets the first free slug with a number appended",
      "(moonbase-2)",
      "error.details.project",
    ]) {
      expect(help, text).toContain(text);
    }
  });
});
