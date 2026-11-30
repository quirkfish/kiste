import { KisteApiError, newIdempotencyKey } from "@kiste/api";
import { PROJECT_COLORS, slugify } from "@kiste/core";
import { createApiClient, describeFailure, resolveConnection } from "../connection.ts";
import { CliError, EXIT_ERROR, usageError } from "../errors.ts";
import { DESCRIPTION_EXCERPT, excerpt, plain } from "../format.ts";
import { optionsHelp } from "../help.ts";
import { choiceOption, stringOption, textOption } from "../options.ts";
import { checkIdempotencyKey, outcomeUnknown, UPLOAD_RETRIES, withHint } from "../uploads.ts";
import type { Subcommand } from "./command.ts";

/**
 * Das vorhandene Projekt aus einem 409 `slug_taken` (ADR 0020): `details.project` mit `id`, `slug` und `name`. Die Form
 * der `details` prüft der Client nicht; passt sie nicht, bleibt es beim allgemeinen Fehler.
 */
function existingProject(err: unknown): { id: string; slug: string; name: string } | undefined {
  if (!(err instanceof KisteApiError) || err.code !== "slug_taken") return undefined;
  const project = (
    err.details as { project?: { id?: unknown; slug?: unknown; name?: unknown } } | undefined
  )?.project;
  return typeof project?.id === "string" &&
    typeof project.slug === "string" &&
    typeof project.name === "string"
    ? { id: project.id, slug: project.slug, name: project.name }
    : undefined;
}

export const projectCreate: Subcommand = {
  name: "create",
  help: [
    "project create <name> [--slug <slug>] [--description <text|@file>] [--color <color>] [--idempotency-key <key>]",
    "  Create a project; its slug is the result, the first part of every reference (project/asset). Only an agent",
    "  token for all projects, or the admin token, may do this (any other token: exit 1, serverCode token_not_allowed).",
    "  The project starts without members: global admins see it, the token reaches it at once, and an admin adds",
    "  humans later. With an agent token, a taken slug (given, or derived from the name) creates nothing and the error",
    "  names the existing project (exit 1, code slug_taken; with --json also as error.details.project with id, slug",
    "  and name): work in that one. The admin token instead gets the first free slug with a number appended",
    "  (space-boys-2), or exit 1 for a taken --slug.",
    optionsHelp([
      [
        "--slug <slug>",
        "The project part of every reference: lowercase letters and digits, separated by single\nhyphens, at most 64 characters (default: derived from the name)",
      ],
      ["--description <text|@file>", "What the project is for; @file reads it from a file"],
      [
        "--color <color>",
        `The color of the project in the web UI, one of ${PROJECT_COLORS.join(", ")}\n(default: the first of these no project has, else the least used one)`,
      ],
      [
        "--idempotency-key <key>",
        "Make the call safe to repeat: after a failure without an answer, run the same command with the\nsame key and no second project appears (default: a random key per run, named in the error\nmessage when it matters)",
      ],
    ]),
    '  Example: kiste project create "Space Boys" --description "Arcade shooter with 2D sprites"',
    "  With --json the output is the project as the API returns it.",
  ].join("\n"),
  options: {
    slug: { type: "string" },
    description: { type: "string" },
    color: { type: "string" },
    "idempotency-key": { type: "string" },
  },
  async run(ctx, { values, positionals }) {
    const [name, ...rest] = positionals;
    if (name === undefined || rest.length > 0) {
      throw usageError("project create takes one argument: the name of the project.");
    }
    if (name.trim() === "") throw usageError("The name of the project must not be empty.");
    const slug = stringOption(values, "slug");
    // Dieselbe Regel wie am Server: Ein Slug ist, was `slugify` aus ihm macht.
    if (slug !== undefined && slugify(slug) !== slug) {
      throw usageError(
        `--slug must be lowercase letters and digits, separated by single hyphens, at most 64 characters (e.g. space-boys), not "${slug}".`,
      );
    }
    const description = await textOption(values, "description");
    const color = choiceOption(values, "color", PROJECT_COLORS);
    const givenKey = stringOption(values, "idempotency-key");
    const key = checkIdempotencyKey(givenKey ?? newIdempotencyKey());

    const connection = await resolveConnection(ctx);
    const { server } = connection;
    const client = createApiClient(ctx, connection);
    try {
      const project = await client.createProject(
        { name, slug, description, color },
        { signal: ctx.rt.signal, retries: UPLOAD_RETRIES, idempotencyKey: key },
      );
      const ref = plain(project.slug);
      const lines = [`Created project ${ref} (${plain(project.name)})`];
      if (project.description) {
        lines.push(`Description: ${excerpt(project.description, DESCRIPTION_EXCERPT)}`);
      }
      lines.push(
        `Upload into it with: kiste push <file> --new ${ref}`,
        `Or start a candidate set with: kiste set create ${ref} <name>`,
      );
      ctx.out.result(project, lines.join("\n"));
    } catch (err) {
      const existing = existingProject(err);
      if (existing) {
        const ref = plain(existing.slug);
        // Mit `--json` steht das Projekt als `details.project` im Fehlerobjekt wie bei REST und MCP: Ein Agent liest den
        // Slug, ohne die Meldung zu zerlegen.
        throw new CliError(
          "slug_taken",
          `Project ${ref} (${plain(existing.name)}) already exists: the slug is taken, nothing was created. Work in it (e.g. kiste set create ${ref} <name>), or choose another name or --slug.`,
          EXIT_ERROR,
          "slug_taken",
          { project: existing },
        );
      }
      const failure = describeFailure(server, err);
      if (failure.serverCode === "token_not_allowed") {
        throw failure.with(
          failure.code,
          "This token may not create projects (HTTP 403): only an agent token for all projects can. Ask a human to create the project or to issue such a token.",
        );
      }
      // Ohne Antwort weiß niemand, ob das Projekt entstand: Wer es noch einmal versucht, nimmt denselben Schlüssel.
      if (givenKey === undefined && outcomeUnknown(err, failure)) {
        throw withHint(
          failure,
          `Run the same command again with --idempotency-key ${key} to be sure nothing is created twice.`,
        );
      }
      throw failure;
    }
  },
};
