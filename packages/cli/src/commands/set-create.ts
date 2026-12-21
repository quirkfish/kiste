import { KisteApiError, newIdempotencyKey } from "@quirkfish/kiste-api";
import { explainNotFound, parseRef } from "../assets.ts";
import { createApiClient, describeFailure, resolveConnection } from "../connection.ts";
import { CliError, EXIT_USAGE, usageError } from "../errors.ts";
import { DESCRIPTION_EXCERPT, excerpt, formatDerivedFrom, plain } from "../format.ts";
import { optionsHelp } from "../help.ts";
import {
  jsonObjectOption,
  stringOption,
  stringsOption,
  tagsOption,
  textOption,
} from "../options.ts";
import { checkIdempotencyKey, outcomeUnknown, UPLOAD_RETRIES, withHint } from "../uploads.ts";
import type { Subcommand } from "./command.ts";

// `project/set#3,#11`: the reference of the set, then the numbers of its candidates, each with `#`.
const DERIVED_FROM = /^([^/\s#]+\/[^/\s#]+)#(\d+(?:,#\d+)*)$/;

/**
 * Whether a 422 `invalid` says that the predecessors are partly raw-material sets and partly not (ADR 0021):
 * `details.field` is then `"raw"`. The message is no use for this; the other `invalid`s on creation quote refs like
 * `raw-footage/a`.
 */
const rawUndecided = (err: unknown) =>
  err instanceof KisteApiError &&
  (err.details as { field?: unknown } | null | undefined)?.field === "raw";

/** A value of `--derived-from` as references `{ ref, number }`, one per number; otherwise a usage error. */
function parseDerivedFrom(value: string) {
  const [, ref, list] = DERIVED_FROM.exec(value) ?? [];
  const numbers = list?.split(",#").map(Number) ?? [];
  if (!ref || numbers.length === 0 || !numbers.every((n) => Number.isSafeInteger(n) && n >= 1)) {
    throw usageError(
      `--derived-from must look like <project/set>#<n>[,#<m>…], e.g. moonbase/ship-run-2#3,#11, not "${value}".`,
    );
  }
  return numbers.map((number) => ({ ref, number }));
}

export const setCreate: Subcommand = {
  name: "create",
  help: [
    "set create <project> <name> [--description <text|@file>] [--tag <name>]… [--target <project/asset>] [--derived-from <project/set>#<n>[,#<m>…]] [--raw|--no-raw] [--provenance <json|@file>] [--idempotency-key <key>]",
    "  Create an empty candidate set for the variants of one run, to choose one; its reference (project/set) is the result.",
    "  Add candidates with set add, then mark your favorite with set favorite whenever you can choose: it becomes",
    "  the current version of the set's target. A set without a favorite is a question to a human: it waits under",
    '  "Questions for you" on their start page until they decide or a newer set with the same target supersedes it.',
    "  A set with a favorite never does.",
    "  Pass --target when the asset exists; a follow-up run for the same asset names the same --target or --derived-from.",
    "  A series of different motifs (nothing to choose) is no set: push each one as its own asset (kiste push).",
    "  If you build the asset from a candidate (cut, tile, convert), create the set with --raw: Kiste then never copies",
    "  a candidate into the target. Push what you built from candidate n as a version of the target (kiste push <file>",
    '  --asset <project/asset> --provenance \'{"sources": ["<project/set>#<n>"]}\'), report it with set built, then mark',
    "  it with set favorite.",
    "  Always give it a description: whoever reviews the set needs to see what it is for (kiste update changes it later).",
    "  Start it with one sentence on the occasion (the issue, the wish or the bug), then what it is for: the cast view of",
    "  the project shows the start of it as the note of the run.",
    optionsHelp([
      [
        "--description <text|@file>",
        "What the set is for, e.g. where the sounds are used; @file reads it from a file",
      ],
      [
        "--tag <name>",
        'Tag for the set, repeatable: --tag sound/ui --tag arcade; lowercase, "/" makes it hierarchical',
      ],
      [
        "--target <project/asset>",
        "The asset this run is for (same project, not archived): your favorite and a human's pick become\nits versions. Without it, a set with --derived-from inherits the one target of those sets; otherwise\nthe first favorite creates an asset named after the set. With --raw, Kiste copies no candidate into\nit: only what you push and report with set built becomes a version (an unbuilt pick gets none), and\nwithout a target the asset of the first set built --asset becomes it. It cannot change later",
      ],
      [
        "--derived-from <project/set>#<n>[,#<m>…]",
        "The candidates this run follows from, e.g. after a run decision in kiste feedback. A set of the same\nproject and candidate numbers that exist, else exit 2 with the valid numbers. Repeat the option for\ncandidates of different sets. Ends the open run decision of those sets",
      ],
      [
        "--raw",
        "Raw material: you build the asset from a candidate; Kiste never copies a candidate into the\ntarget, and you report each version you built with set built. Without --raw or --no-raw, a set\nwith --derived-from inherits it from those sets (if they differ: exit 2, pass one of both);\notherwise it is no raw-material set. It cannot change later",
      ],
      ["--no-raw", "No raw-material set, even if the sets of --derived-from are"],
      [
        "--provenance <json|@file>",
        "Provenance shared by all candidates (tool, workflow, …), a JSON object;\nthe own values of a candidate win",
      ],
      [
        "--idempotency-key <key>",
        "Make the call safe to repeat: after a failure without an answer, run the same command with the\nsame key and no second set appears (default: a random key per run, named in the error message\nwhen it matters)",
      ],
    ]),
    '  Example: kiste set create moonbase "Ship Run 3" --description "Seeds 1–40 for the hero ship" --derived-from moonbase/ship-run-2#3,#11',
    '  Example: kiste set create moonbase "Ship Run 1" --description "Hero ship, side view" --target moonbase/ship',
    "  With --json the output is the candidate set as the API returns it.",
  ].join("\n"),
  options: {
    description: { type: "string" },
    tag: { type: "string", multiple: true },
    provenance: { type: "string" },
    "idempotency-key": { type: "string" },
    "derived-from": { type: "string", multiple: true },
    target: { type: "string" },
    raw: { type: "boolean" },
    "no-raw": { type: "boolean" },
  },
  async run(ctx, { values, positionals }) {
    const [project, name, ...rest] = positionals;
    if (project === undefined || name === undefined || rest.length > 0) {
      throw usageError(
        "set create takes two arguments: the project (slug or ID) and the name of the set.",
      );
    }
    if (project.trim() === "")
      throw usageError("set create needs the project (slug or ID), not an empty value.");
    if (name.trim() === "") throw usageError("The name of the set must not be empty.");
    const description = await textOption(values, "description");
    const tags = tagsOption(values, "tag");
    const provenance = await jsonObjectOption(values, "provenance");
    const derivedFrom = stringsOption(values, "derived-from").flatMap(parseDerivedFrom);
    const targetRef = stringOption(values, "target");
    const target = targetRef === undefined ? undefined : parseRef(targetRef);
    if (values.raw === true && values["no-raw"] === true) {
      throw usageError("--raw and --no-raw contradict each other. Use one of them.");
    }
    // Without either, `raw` is missing from the request: then the set inherits the flag of its predecessors (ADR 0021).
    const raw = values.raw === true ? true : values["no-raw"] === true ? false : undefined;
    if (derivedFrom.length > 0 && provenance && "derivedFrom" in provenance) {
      throw usageError(
        '--derived-from and "derivedFrom" in --provenance both name the origin. Use one of them.',
      );
    }
    const givenKey = stringOption(values, "idempotency-key");
    const key = checkIdempotencyKey(givenKey ?? newIdempotencyKey());

    const connection = await resolveConnection(ctx);
    const { server } = connection;
    const client = createApiClient(ctx, connection);
    try {
      const set = await client.createCandidateSet(
        project,
        {
          name,
          description,
          tags: tags.length > 0 ? tags : undefined,
          provenance: derivedFrom.length > 0 ? { ...provenance, derivedFrom } : provenance,
          target,
          raw,
        },
        { signal: ctx.rt.signal, retries: UPLOAD_RETRIES, idempotencyKey: key },
      );
      const lines = [`Created candidate set ${plain(set.ref)}`, `Web UI: ${plain(set.url)}`];
      if (set.description) {
        lines.push(`Description: ${excerpt(set.description, DESCRIPTION_EXCERPT)}`);
      }
      if (set.tags.length > 0) lines.push(`Tags: ${set.tags.map(plain).join(", ")}`);
      if (set.derivedFrom.length > 0) {
        lines.push(`Derived from: ${formatDerivedFrom(set.derivedFrom)}`);
      }
      if (set.target) lines.push(`Target: ${plain(set.target.ref)}`);
      lines.push(`Add candidates with: kiste set add ${plain(set.ref)} <files…>`);
      // ADR 0021: Kiste never copies here; the agent builds, uploads, reports and then sets the favorite.
      if (set.raw === true) {
        lines.push(
          `Raw material: push what you build from candidate n to the target, then kiste set built ${plain(set.ref)} <n> and kiste set favorite ${plain(set.ref)} <n>`,
        );
      }
      ctx.out.result(set, lines.join("\n"));
    } catch (err) {
      const failure = explainNotFound(
        describeFailure(server, err),
        `Project ${project} not found. Check the project slug and that your token may use it.`,
      );
      // 422 `invalid` with `--derived-from` or `--target`: a reference or the target is wrong; the server's message
      // says what (the valid numbers, different targets of the predecessors, a target that is not an asset).
      if ((derivedFrom.length > 0 || target !== undefined) && failure.serverCode === "invalid") {
        const usage = new CliError("usage", failure.message, EXIT_USAGE, failure.serverCode);
        // The predecessors are partly raw-material sets and partly not: then the call must state `raw`.
        throw raw === undefined && derivedFrom.length > 0 && rawUndecided(err)
          ? withHint(usage, "Say whether this set is raw material: pass --raw or --no-raw.")
          : usage;
      }
      // Without an answer nobody knows whether the set was created: whoever tries again uses the same key.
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
