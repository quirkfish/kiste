import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { PROJECT_COLORS } from "@kiste/core";
import { describe, expect, test } from "vitest";
import { json, kiste, type Recorded, recordingFetch, SERVER, TOKEN, tempDir } from "../testing.ts";

const env = { KISTE_SERVER: SERVER, KISTE_TOKEN: TOKEN };
const CREATE = "/api/v1/projects";

const jsonBody = (request: Recorded | undefined) => JSON.parse(request?.body.toString() || "null");

/** Das Projekt, wie der Server es nach dem Anlegen liefert; ohne Farbe im Body vergibt er `amber`, hier die nächste freie. */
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

/** Ein Server, der anlegt, was die Anfrage nennt; mit `reject` antwortet er statt dessen mit einem Fehler. */
function createServer(reject?: Response) {
  return recordingFetch({
    [`POST ${CREATE}`]: (request) =>
      reject ? reject.clone() : json(projectOf(jsonBody(request)), 201),
  });
}

describe("project create", () => {
  test("legt an mit Name, Slug und Beschreibung in einer Anfrage mit Idempotency-Key; die Ausgabe nennt den nächsten Schritt", async () => {
    const { fetch, requests } = createServer();
    const result = await kiste(
      ["project", "create", "Moon Base", "--slug", "moon", "--description", "Alles für den Mond"],
      { env, fetch },
    );
    expect(result.code).toBe(0);
    expect(result.stderr).toBe("");
    expect(result.stdout).toBe(
      [
        "Created project moon (Moon Base)",
        "Description: Alles für den Mond",
        "Upload into it with: kiste push <file> --new moon",
        "Or start a candidate set with: kiste set create moon <name>",
        "",
      ].join("\n"),
    );
    expect(requests.map(jsonBody)).toEqual([
      { name: "Moon Base", slug: "moon", description: "Alles für den Mond" },
    ]);
    expect(requests[0]?.headers.get("idempotency-key")).toMatch(/^[0-9a-f]{32}$/);
    expect(requests[0]?.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
  });

  test("--json: das Projekt wie die API es liefert; --description @datei liest die Datei; ein eigener Schlüssel geht mit", async () => {
    const dir = tempDir();
    writeFileSync(join(dir, "projekt.md"), "Ein Spiel\n");
    const { fetch, requests } = createServer();
    const result = await kiste(
      [
        "project",
        "create",
        "Moon Base",
        "--description",
        `@${join(dir, "projekt.md")}`,
        "--idempotency-key",
        "projekt-1",
        "--json",
      ],
      { env, fetch },
    );
    expect(result.code).toBe(0);
    expect(result.stderr).toBe("");
    expect(JSON.parse(result.stdout)).toEqual(
      projectOf({ name: "Moon Base", description: "Ein Spiel" }),
    );
    expect(requests.map(jsonBody)).toEqual([{ name: "Moon Base", description: "Ein Spiel" }]);
    expect(requests[0]?.headers.get("idempotency-key")).toBe("projekt-1");
  });

  test("--color schickt die Farbe mit, --json zeigt die vergebene; ohne --color geht keine mit (ADR 0029)", async () => {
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
    // Jede Farbe der Palette geht durch.
    for (const color of PROJECT_COLORS) {
      const result = await kiste(["project", "create", "Moon Base", "--color", color, "--json"], {
        env,
        fetch,
      });
      expect(result.code, color).toBe(0);
    }
    // Ohne `--color` fehlt der Schlüssel im Body ganz: Ein Server ohne Farben (vor ADR 0029) lehnt ihn nicht ab, und
    // der neue vergibt die nächste freie.
    const without = await kiste(["project", "create", "Moon Base", "--json"], { env, fetch });
    expect(JSON.parse(without.stdout).color).toBe("teal");
    expect(requests.map(jsonBody)).toEqual([
      { name: "Moon Base", color: "orchid" },
      ...PROJECT_COLORS.map((color) => ({ name: "Moon Base", color })),
      { name: "Moon Base" },
    ]);
    expect(requests.at(-1)?.body.toString()).not.toContain("color");
  });

  test("Slug vergeben: Exit 1 mit dem vorhandenen Projekt, Code slug_taken auch in --json", async () => {
    const taken = json(
      {
        error: {
          code: "slug_taken",
          message: "Slug „space-boys“ ist bereits vergeben",
          details: { project: { id: "p1", slug: "space-boys", name: "Space Boys" } },
        },
      },
      409,
    );
    const { fetch, requests } = createServer(taken);
    const result = await kiste(["project", "create", "Space Boys"], { env, fetch });
    expect(result.code).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).toBe(
      "kiste: Project space-boys (Space Boys) already exists: the slug is taken, nothing was created. Work in it (e.g. kiste set create space-boys <name>), or choose another name or --slug.\n",
    );
    // Ein 409 wiederholt der Client nicht.
    expect(requests).toHaveLength(1);

    // Mit --json steht das vorhandene Projekt als Daten im Fehlerobjekt, wie bei REST und MCP: Ein Agent liest den
    // Slug, ohne die Meldung zu zerlegen.
    const machine = await kiste(["project", "create", "Space Boys", "--json"], { env, fetch });
    expect(machine.code).toBe(1);
    expect(JSON.parse(machine.stdout)).toEqual({
      error: {
        code: "slug_taken",
        serverCode: "slug_taken",
        message: expect.stringContaining("Project space-boys"),
        details: { project: { id: "p1", slug: "space-boys", name: "Space Boys" } },
      },
    });
  });

  test("ein Token, das keine Projekte anlegen darf: Exit 1 mit englischer Erklärung und serverCode token_not_allowed", async () => {
    const { fetch } = createServer(
      json(
        {
          error: {
            code: "token_not_allowed",
            message: "Mit diesem API-Token nicht erlaubt",
          },
        },
        403,
      ),
    );
    const result = await kiste(["project", "create", "Neu"], { env, fetch });
    expect(result.code).toBe(1);
    expect(result.stderr).toBe(
      "kiste: This token may not create projects (HTTP 403): only an agent token for all projects can. Ask a human to create the project or to issue such a token.\n",
    );
    const machine = await kiste(["project", "create", "Neu", "--json"], { env, fetch });
    expect(JSON.parse(machine.stdout).error).toMatchObject({
      code: "forbidden",
      serverCode: "token_not_allowed",
    });
  });

  test("Aufruffehler (Exit 2), bevor etwas gesendet wird", async () => {
    const { fetch, requests } = createServer();
    for (const [args, message] of [
      [["project", "create"], "project create takes one argument: the name of the project."],
      [["project", "create", "A", "B"], "project create takes one argument"],
      [["project", "create", " "], "The name of the project must not be empty."],
      [["project", "create", "A", "--slug", "Moon Base"], "--slug must be lowercase letters"],
      [["project", "create", "A", "--slug", "moon--base"], 'not "moon--base"'],
      [["project", "create", "A", "--slug", "x".repeat(65)], "at most 64 characters"],
      [["project", "create", "A", "--idempotency-key", "mit leerzeichen"], "--idempotency-key"],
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

  test("Hilfe: kiste --help listet den Befehl, kiste project --help nennt Optionen, Token und slug_taken", async () => {
    expect((await kiste(["--help"])).stdout).toContain("project <create> …");
    const help = (await kiste(["project", "--help"])).stdout;
    for (const text of [
      "project create <name> [--slug <slug>] [--description <text|@file>] [--color <color>] [--idempotency-key <key>]",
      // Die Hilfe nennt die zehn Schlüssel, in der Reihenfolge der Vergabe, und was ohne `--color` gilt.
      "--color <color>",
      `The color of the project in the web UI, one of ${PROJECT_COLORS.join(", ")}`,
      "(default: the first of these no project has, else the least used one)",
      "Only an agent",
      "token for all projects",
      "slug_taken",
      'kiste project create "Space Boys"',
      // Das Admin-Token darf auch und bekommt bei einem vergebenen Slug aus dem Namen einen freien (ADR 0020 behält
      // `slug_taken` Agenten vor); die Hilfe verspricht `slug_taken` nur für Agenten-Tokens.
      "or the admin token",
      "With an agent token, a taken slug",
      "The admin token instead gets the first free slug with a number appended",
      "(space-boys-2)",
      "error.details.project",
    ]) {
      expect(help, text).toContain(text);
    }
  });
});
