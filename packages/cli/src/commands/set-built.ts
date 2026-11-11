import { newIdempotencyKey, type SetBuilt } from "@kiste/api";
import { explainNotFound, parseRef, resolveCandidateSet } from "../assets.ts";
import { createApiClient, describeFailure, resolveConnection } from "../connection.ts";
import { CliError, EXIT_USAGE, usageError } from "../errors.ts";
import { plain } from "../format.ts";
import { optionsHelp } from "../help.ts";
import { integerOption, stringOption } from "../options.ts";
import { checkIdempotencyKey, outcomeUnknown, UPLOAD_RETRIES, withHint } from "../uploads.ts";
import type { Subcommand } from "./command.ts";

/**
 * Was ein Agent zu den Fehlern von `set built` wissen muss (ADR 0021); die Meldung des Servers ist Deutsch. Die Archiv-Codes
 * erklärt schon `describeFailure` (`EXPLAINED` in `connection.ts`).
 */
const HINTS: Record<string, string> = {
  agent_only:
    "Only agent tokens report built versions; a human takes a candidate in the web UI. Use the token of an agent account.",
  set_not_raw:
    'The set is no raw-material set: there your favorite becomes a version of the target by itself (kiste set favorite). For candidates you build from, create the set with "kiste set create … --raw".',
  target_mismatch:
    "--asset names another asset than the target of the set. Leave --asset out or name the target (kiste show <project/set> shows it).",
  version_taken:
    "That version of the target belongs to a candidate of another set. Push the version you built from this candidate and report that one (--version <n>).",
  target_moved:
    "The target asset of the set now lives in another project; a human has to move it back.",
};

/** Was nach der Meldung zu tun ist: `isPick` und die Entscheidung sagen, ob inzwischen anders gewählt wurde. */
function nextStep(result: SetBuilt): string {
  const { set, number, isPick } = result;
  const ref = plain(set.ref);
  if (isPick) {
    return set.decision?.kind === "picked"
      ? `It is the pick of the set. If kiste feedback shows an open thread "Gewählt: #${number} …" on it, resolve it: kiste comment --resolve <id>.`
      : "It is the pick of the set.";
  }
  if (set.decision?.kind === "picked" && set.pick !== null) {
    return `A human has picked candidate #${set.pick} in the meantime, not #${number}; see kiste feedback.`;
  }
  if (set.decision) return "A human decided that no candidate of the set fits; see kiste feedback.";
  if (set.pick === null) {
    return `Next, mark it as your favorite to make it the pick: kiste set favorite ${ref} ${number}`;
  }
  return `The pick of the set is still #${set.pick}, your favorite. To recommend this one instead: kiste set favorite ${ref} ${number}`;
}

export const setBuilt: Subcommand = {
  name: "built",
  help: [
    "set built <project/set> <number> [--asset <project/asset>] [--version <n>] [--idempotency-key <key>]",
    "  Report a version you built from a candidate of a raw-material set (set create --raw; agent tokens only). Kiste",
    "  never copies a candidate of such a set into the target: you build the asset from the candidate (cut, tile,",
    "  convert), push it as a version of the target (kiste push <file> --asset <project/asset> --provenance",
    '  \'{"sources": ["<project/set>#<n>"]}\'), report it here, then mark the candidate with set favorite. A raw set takes',
    "  a favorite only for a built candidate (exit 1, not_built). The report only links the candidate to that version:",
    "  favorite, pick, decision and the current version of the target stay as they are; it also works after a decision.",
    '  If a human takes a candidate you have not built, kiste feedback shows "Pick: #3 (not built yet)" and a thread',
    '  "Gewählt: … Bau daraus eine neue Version." on it: check that the thread is still open, build, push, report it',
    "  here, then kiste comment --resolve <id>. The output says when the candidate is no longer the pick.",
    "  Errors: set_not_raw (the set is no raw-material set), target_mismatch (--asset is not the target, exit 2),",
    "  version_taken (the version belongs to a candidate of another set).",
    optionsHelp([
      [
        "--asset <project/asset>",
        "The target asset (same project as the set, not archived). Needed while the set has no target;\nthen it becomes the target. With a target, leave it out or name that target",
      ],
      ["--version <n>", "The version of the target you built (default: the current one)"],
      [
        "--idempotency-key <key>",
        "Make the call safe to repeat: after a failure without an answer, run the same command with the\nsame key (default: a random key per run, named in the error message when it matters)",
      ],
    ]),
    "  Example: kiste set built zwergen-idler/durst-aufnahmen 1 --asset zwergen-idler/durst",
    "  With --json the output is {set, number, version, isPick} as the API returns it (set.target names the target).",
  ].join("\n"),
  options: {
    asset: { type: "string" },
    version: { type: "string" },
    "idempotency-key": { type: "string" },
  },
  async run(ctx, { values, positionals }) {
    const [refArg, numberArg, ...rest] = positionals;
    if (refArg === undefined || numberArg === undefined || rest.length > 0) {
      throw usageError("set built takes the candidate set (project/set) and one candidate number.");
    }
    const ref = parseRef(refArg);
    if (!/^[1-9]\d{0,8}$/.test(numberArg)) {
      throw usageError(`Candidate numbers are whole numbers from 1, not "${numberArg}".`);
    }
    const number = Number(numberArg);
    const assetArg = stringOption(values, "asset");
    const asset = assetArg === undefined ? undefined : parseRef(assetArg);
    const version = integerOption(values, "version", { min: 1, max: 999_999_999 });
    const givenKey = stringOption(values, "idempotency-key");
    const key = checkIdempotencyKey(givenKey ?? newIdempotencyKey());

    const connection = await resolveConnection(ctx);
    const { server } = connection;
    const client = createApiClient(ctx, connection);
    const set = await resolveCandidateSet(server, client, ref);
    try {
      const result = await client.setBuilt(
        set.id,
        { number, asset, version },
        { signal: ctx.rt.signal, retries: UPLOAD_RETRIES, idempotencyKey: key },
      );
      const target = result.set.target;
      ctx.out.result(
        result,
        [
          `Built: candidate #${result.number} of ${plain(result.set.ref)} is ${target ? plain(target.ref) : "the target"} version ${result.version}.`,
          nextStep(result),
          `Web UI: ${plain(result.set.url)}`,
        ].join("\n"),
      );
    } catch (err) {
      const failure = explainNotFound(
        describeFailure(server, err),
        `Candidate set ${set.ref} not found.`,
      );
      const hint = HINTS[failure.serverCode ?? ""];
      // 422: Ein Argument stimmt nicht (unbekannter Kandidat, unbekannte Version, fehlendes oder falsches `--asset`).
      if (failure.serverCode === "invalid" || failure.serverCode === "target_mismatch") {
        const usage = new CliError("usage", failure.message, EXIT_USAGE, failure.serverCode);
        throw hint ? withHint(usage, hint) : usage;
      }
      if (hint) throw withHint(failure, hint);
      if (givenKey === undefined && outcomeUnknown(err, failure)) {
        throw withHint(
          failure,
          `Run the same command again with --idempotency-key ${key} to be sure nothing is reported twice.`,
        );
      }
      throw failure;
    }
  },
};
