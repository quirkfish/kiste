import { newIdempotencyKey } from "@kiste/api";
import { explainNotFound } from "../assets.ts";
import { createApiClient, describeFailure, resolveConnection } from "../connection.ts";
import { CliError, EXIT_USAGE, usageError } from "../errors.ts";
import { formatDerivedFrom, plain } from "../format.ts";
import { optionsHelp } from "../help.ts";
import { jsonObjectOption, stringOption, stringsOption } from "../options.ts";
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
    "set create <project> <name> [--derived-from <project/set>#<n>[,#<m>…]] [--provenance <json|@file>] [--idempotency-key <key>]",
    "  Create an empty candidate set; its reference (project/set) is the result. Add candidates with set add.",
    optionsHelp([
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
    '  Example: kiste set create space-boys "Schiff Lauf 3" --derived-from space-boys/schiff-lauf-2#3,#11',
    "  With --json the output is the candidate set as the API returns it.",
  ].join("\n"),
  options: {
    provenance: { type: "string" },
    "idempotency-key": { type: "string" },
    "derived-from": { type: "string", multiple: true },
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
    const provenance = await jsonObjectOption(values, "provenance");
    const derivedFrom = stringsOption(values, "derived-from").flatMap(parseDerivedFrom);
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
        { name, provenance: derivedFrom.length > 0 ? { ...provenance, derivedFrom } : provenance },
        { signal: ctx.rt.signal, retries: UPLOAD_RETRIES, idempotencyKey: key },
      );
      const origin =
        set.derivedFrom.length > 0 ? `\nDerived from: ${formatDerivedFrom(set.derivedFrom)}` : "";
      ctx.out.result(
        set,
        `Created candidate set ${plain(set.ref)}\nWeb UI: ${plain(set.url)}${origin}\nAdd candidates with: kiste set add ${plain(set.ref)} <files…>`,
      );
    } catch (err) {
      const failure = explainNotFound(
        describeFailure(server, err),
        `Project ${project} not found. Check the project slug and that your token may use it.`,
      );
      // 422 `invalid` mit `--derived-from`: Ein Verweis stimmt nicht; die Meldung des Servers nennt die gültigen Nummern.
      if (derivedFrom.length > 0 && failure.serverCode === "invalid") {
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
