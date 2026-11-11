import { newIdempotencyKey } from "@kiste/api";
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

// `projekt/set#3,#11`: die Referenz des Sets, dann die Nummern seiner Kandidaten, jede mit `#`.
const DERIVED_FROM = /^([^/\s#]+\/[^/\s#]+)#(\d+(?:,#\d+)*)$/;

/** Ein Wert von `--derived-from` als Verweise `{ ref, number }`, einer je Nummer; sonst ein Aufruffehler. */
function parseDerivedFrom(value: string) {
  const [, ref, list] = DERIVED_FROM.exec(value) ?? [];
  const numbers = list?.split(",#").map(Number) ?? [];
  if (!ref || numbers.length === 0 || !numbers.every((n) => Number.isSafeInteger(n) && n >= 1)) {
    throw usageError(
      `--derived-from must look like <project/set>#<n>[,#<m>…], e.g. space-boys/schiff-lauf-2#3,#11, not "${value}".`,
    );
  }
  return numbers.map((number) => ({ ref, number }));
}

export const setCreate: Subcommand = {
  name: "create",
  help: [
    "set create <project> <name> [--description <text|@file>] [--tag <name>]… [--target <project/asset>] [--derived-from <project/set>#<n>[,#<m>…]] [--provenance <json|@file>] [--idempotency-key <key>]",
    "  Create an empty candidate set for the variants of one run, to choose one; its reference (project/set) is the result.",
    "  Add candidates with set add, then mark your favorite with set favorite whenever you can choose: it becomes",
    "  the current version of the set's target. A set without a favorite is a question to a human: it waits in their",
    "  inbox until they decide or a newer set with the same target supersedes it. A set with a favorite never does.",
    "  Pass --target when the asset exists; a follow-up run for the same asset names the same --target or --derived-from.",
    "  A series of different motifs (nothing to choose) is no set: push each one as its own asset (kiste push).",
    "  Always give it a description: whoever reviews the set needs to see what it is for (kiste update changes it later).",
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
        "The asset this run is for (same project, not archived): your favorite and a human's pick become\nits versions. Without it, a set with --derived-from inherits the one target of those sets; otherwise\nthe first favorite creates an asset named after the set. It cannot change later",
      ],
      [
        "--derived-from <project/set>#<n>[,#<m>…]",
        "The candidates this run follows from, e.g. after a run decision in kiste feedback. A set of the same\nproject and candidate numbers that exist, else exit 2 with the valid numbers. Repeat the option for\ncandidates of different sets. Ends the open run decision of those sets",
      ],
      [
        "--provenance <json|@file>",
        "Provenance shared by all candidates (tool, workflow, …), a JSON object;\nthe own values of a candidate win",
      ],
      [
        "--idempotency-key <key>",
        "Make the call safe to repeat: after a failure without an answer, run the same command with the\nsame key and no second set appears (default: a random key per run, named in the error message\nwhen it matters)",
      ],
    ]),
    '  Example: kiste set create space-boys "Schiff Lauf 3" --description "Seeds 1–40 for the hero ship" --derived-from space-boys/schiff-lauf-2#3,#11',
    '  Example: kiste set create space-boys "Schiff Lauf 1" --description "Hero ship, side view" --target space-boys/schiff',
    "  With --json the output is the candidate set as the API returns it.",
  ].join("\n"),
  options: {
    description: { type: "string" },
    tag: { type: "string", multiple: true },
    provenance: { type: "string" },
    "idempotency-key": { type: "string" },
    "derived-from": { type: "string", multiple: true },
    target: { type: "string" },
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
      ctx.out.result(set, lines.join("\n"));
    } catch (err) {
      const failure = explainNotFound(
        describeFailure(server, err),
        `Project ${project} not found. Check the project slug and that your token may use it.`,
      );
      // 422 `invalid` mit `--derived-from` oder `--target`: Ein Verweis oder das Ziel stimmt nicht; die Meldung des
      // Servers sagt, was (die gültigen Nummern, verschiedene Ziele der Vorgänger, ein Ziel, das kein Asset ist).
      if ((derivedFrom.length > 0 || target !== undefined) && failure.serverCode === "invalid") {
        throw new CliError("usage", failure.message, EXIT_USAGE, failure.serverCode);
      }
      // Ohne Antwort weiß niemand, ob das Set entstand: Wer es noch einmal versucht, nimmt denselben Schlüssel.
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
