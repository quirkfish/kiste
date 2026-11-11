import { newIdempotencyKey } from "@kiste/api";
import { explainNotFound, parseRef, resolveCandidateSet } from "../assets.ts";
import { createApiClient, describeFailure, resolveConnection } from "../connection.ts";
import { usageError } from "../errors.ts";
import { plain } from "../format.ts";
import { optionsHelp } from "../help.ts";
import { stringOption } from "../options.ts";
import { checkIdempotencyKey, outcomeUnknown, UPLOAD_RETRIES, withHint } from "../uploads.ts";
import type { Subcommand } from "./command.ts";

/**
 * Was ein Agent zu den Fehlern des Favoriten wissen muss (ADR 0020); die Meldung des Servers ist Deutsch. Die Archiv-Codes
 * erklärt schon `describeFailure` (`EXPLAINED` in `connection.ts`).
 */
const HINTS: Record<string, string> = {
  agent_only:
    "Only agent tokens mark a favorite; a human decides in the web UI. Use the token of an agent account.",
  set_decided:
    'A human already decided on this set; it takes no more favorites. Create a follow-up set with "kiste set create … --derived-from <project/set>#<n>". In a raw-material set, report what you built for the pick with kiste set built; after a decision it needs no favorite.',
  target_moved:
    "The target asset of the set now lives in another project; a human has to move it back.",
  not_built:
    "In a raw-material set only a built candidate can be the favorite: push the version you built from it to the target, report it with kiste set built <project/set> <number>, then mark it again.",
};

export const setFavorite: Subcommand = {
  name: "favorite",
  help: [
    "set favorite <project/set> <number> [--idempotency-key <key>]",
    "  Mark the candidate you recommend (agent tokens only; one per set, a new one replaces it). It becomes the",
    "  current draft version of the set's target asset at once; keep working with that asset (kiste pull, kiste push)",
    '  instead of waiting for a human. Without a target, a new asset named after the set (without "Lauf N") becomes',
    "  the target. Marking an earlier favorite again makes its version current again. A human may pick another",
    "  candidate later; if they take it, its version becomes the current one of the target. kiste feedback then shows",
    "  the decision and a thread on that candidate, in the set's group.",
    "  After a decision the set takes no favorite (exit 1, set_decided): create a follow-up set with --derived-from.",
    "  In a raw-material set (set create --raw) Kiste copies nothing: only a candidate you reported with set built can",
    "  be the favorite (else exit 1, not_built), and the version you built from it becomes the current one.",
    optionsHelp([
      [
        "--idempotency-key <key>",
        "Make the call safe to repeat: after a failure without an answer, run the same command with the\nsame key (default: a random key per run, named in the error message when it matters)",
      ],
    ]),
    "  With --json the output is the candidate set as the API returns it (favorite, pick, target).",
  ].join("\n"),
  options: {
    "idempotency-key": { type: "string" },
  },
  async run(ctx, { values, positionals }) {
    const [refArg, numberArg, ...rest] = positionals;
    if (refArg === undefined || numberArg === undefined || rest.length > 0) {
      throw usageError(
        "set favorite takes the candidate set (project/set) and one candidate number.",
      );
    }
    const ref = parseRef(refArg);
    if (!/^[1-9]\d{0,8}$/.test(numberArg)) {
      throw usageError(`Candidate numbers are whole numbers from 1, not "${numberArg}".`);
    }
    const number = Number(numberArg);
    const givenKey = stringOption(values, "idempotency-key");
    const key = checkIdempotencyKey(givenKey ?? newIdempotencyKey());

    const connection = await resolveConnection(ctx);
    const { server } = connection;
    const client = createApiClient(ctx, connection);
    const set = await resolveCandidateSet(server, client, ref);
    try {
      const result = await client.setFavorite(set.id, number, {
        signal: ctx.rt.signal,
        retries: UPLOAD_RETRIES,
        idempotencyKey: key,
      });
      const { target } = result;
      const lines = [`Favorite of ${plain(result.ref)}: candidate #${number}.`];
      if (target) {
        lines.push(
          `It is now ${plain(target.ref)} version ${target.version ?? "-"}, the current version (draft).`,
          `Web UI: ${plain(target.url)}`,
          `Keep working with: kiste pull ${plain(target.ref)}`,
        );
      }
      ctx.out.result(result, lines.join("\n"));
    } catch (err) {
      const failure = explainNotFound(
        describeFailure(server, err),
        `Candidate set ${set.ref} not found.`,
      );
      const hint = HINTS[failure.serverCode ?? ""];
      if (hint) throw withHint(failure, hint);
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
