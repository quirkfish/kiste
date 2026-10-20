import { newIdempotencyKey } from "@kiste/api";
import { explainNotFound } from "../assets.ts";
import { createApiClient, describeFailure, resolveConnection } from "../connection.ts";
import { usageError } from "../errors.ts";
import { plain } from "../format.ts";
import { optionsHelp } from "../help.ts";
import { jsonObjectOption, stringOption } from "../options.ts";
import { checkIdempotencyKey, outcomeUnknown, UPLOAD_RETRIES, withHint } from "../uploads.ts";
import type { Subcommand } from "./command.ts";

export const setCreate: Subcommand = {
  name: "create",
  help: [
    "set create <project> <name> [--provenance <json|@file>] [--idempotency-key <key>]",
    "  Create an empty candidate set; its reference (project/set) is the result. Add candidates with set add.",
    optionsHelp([
      [
        "--provenance <json|@file>",
        "Provenance shared by all candidates (tool, workflow, …), a JSON object;\nthe own values of a candidate win",
      ],
      [
        "--idempotency-key <key>",
        "Make the call safe to repeat: after a failure without an answer, run the same command with the\nsame key and no second set appears (default: a random key per run, named in the error message\nwhen it matters)",
      ],
    ]),
    "  With --json the output is the candidate set as the API returns it.",
  ].join("\n"),
  options: { provenance: { type: "string" }, "idempotency-key": { type: "string" } },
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
    const givenKey = stringOption(values, "idempotency-key");
    const key = checkIdempotencyKey(givenKey ?? newIdempotencyKey());

    const connection = await resolveConnection(ctx);
    const { server } = connection;
    const client = createApiClient(ctx, connection);
    try {
      const set = await client.createCandidateSet(
        project,
        { name, provenance },
        { signal: ctx.rt.signal, retries: UPLOAD_RETRIES, idempotencyKey: key },
      );
      ctx.out.result(
        set,
        `Created candidate set ${plain(set.ref)}\nWeb UI: ${plain(set.url)}\nAdd candidates with: kiste set add ${plain(set.ref)} <files…>`,
      );
    } catch (err) {
      const failure = explainNotFound(
        describeFailure(server, err),
        `Project ${project} not found. Check the project slug and that your token may use it.`,
      );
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
