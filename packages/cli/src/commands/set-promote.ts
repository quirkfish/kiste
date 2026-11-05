import { type KisteClient, newIdempotencyKey } from "@kiste/api";
import { CANDIDATES_PER_REQUEST } from "@kiste/core";
import { explainNotFound, parseRef, resolveCandidateSet } from "../assets.ts";
import { call, createApiClient, describeFailure, resolveConnection } from "../connection.ts";
import { CliError, usageError } from "../errors.ts";
import { plain } from "../format.ts";
import { optionsHelp } from "../help.ts";
import { stringOption } from "../options.ts";
import { checkIdempotencyKey, outcomeUnknown, UPLOAD_RETRIES, withHint } from "../uploads.ts";
import type { Subcommand } from "./command.ts";

/** Kandidatennummern der Kommandozeile: positive ganze Zahlen, jede nur einmal, höchstens so viele wie ein Request. */
function parseNumbers(args: string[]): number[] {
  const numbers = args.map((arg) => {
    if (!/^[1-9]\d*$/.test(arg)) {
      throw usageError(`Candidate numbers are whole numbers from 1, not "${arg}".`);
    }
    return Number(arg);
  });
  const repeated = numbers.find((n, i) => numbers.indexOf(n) !== i);
  if (repeated !== undefined) throw usageError(`Candidate ${repeated} is given twice.`);
  if (numbers.length > CANDIDATES_PER_REQUEST) {
    throw usageError(`At most ${CANDIDATES_PER_REQUEST} candidates can be kept at once.`);
  }
  return numbers;
}

/** Die Seitengröße von `GET /candidate-sets/{id}`, höchstens. */
const CANDIDATES_PAGE_SIZE = 200;

/**
 * Die IDs der Kandidaten zu ihren Nummern: Das Behalten braucht IDs, die Kommandozeile kennt Nummern. Blättert durch
 * das Set (nach Nummer sortiert, 200 je Seite), bis alle gefunden sind. Eine unbekannte Nummer ist ein Aufruffehler,
 * und es ist noch nichts behalten.
 */
async function candidateIds(
  server: string,
  client: KisteClient,
  set: { id: string; ref: string },
  numbers: number[],
): Promise<string[]> {
  const wanted = new Set(numbers);
  const found = new Map<number, string>();
  const cursors = new Set<string>();
  let cursor: string | undefined;
  do {
    const page = await call(
      server,
      client.api.GET("/candidate-sets/{id}", {
        params: { path: { id: set.id }, query: { limit: CANDIDATES_PAGE_SIZE, cursor } },
      }),
    );
    for (const candidate of page.candidates) {
      if (wanted.has(candidate.number)) found.set(candidate.number, candidate.id);
    }
    cursor = found.size === wanted.size ? undefined : page.nextCursor;
    // Ein Server, der denselben Cursor noch einmal nennt, ließe die Schleife ewig laufen.
    if (cursor !== undefined && cursors.has(cursor)) {
      throw new CliError("server", `${server} sent the same page cursor twice. Try again later.`);
    }
    if (cursor !== undefined) cursors.add(cursor);
  } while (cursor !== undefined);

  const unknown = numbers.filter((n) => !found.has(n));
  if (unknown.length > 0) {
    throw usageError(
      `${set.ref} has no candidate ${unknown.join(", ")}. Nothing was kept. The numbers are in the output of "kiste show ${set.ref}".`,
    );
  }
  // In der Reihenfolge der Kommandozeile: So werden die Kandidaten zu Versionen.
  return numbers.map((n) => found.get(n) ?? "");
}

export const setPromote: Subcommand = {
  name: "promote",
  help: [
    "set promote <project/set> <number…> --new <name> [--idempotency-key <key>]",
    "  Keep candidates, given by their numbers in the set, as a new asset of their own (it is no decision on the set).",
    optionsHelp([
      ["--new <name>", "Create a new asset with this name in the project of the set"],
      [
        "--idempotency-key <key>",
        "Make the call safe to repeat: after a failure without an answer, run the same command with the\nsame key and nothing is kept twice (default: a random key per run, named in the error message\nwhen it matters)",
      ],
    ]),
    "  Several candidates become versions of the new asset in the order given; each can be kept once, the set's pick",
    "  not at all (it is already in the target). A candidate goes into an existing asset only as your favorite",
    '  (set favorite) or a human\'s pick. The candidate numbers are the version numbers of "kiste show <set>". With',
    "  --json the output is {asset, versions}.",
  ].join("\n"),
  options: {
    new: { type: "string" },
    // Nur noch für die Meldung: `--asset` (neue Versionen eines bestehenden Assets) entfiel mit ADR 0020.
    asset: { type: "string" },
    "idempotency-key": { type: "string" },
  },
  async run(ctx, { values, positionals }) {
    // Vor allem anderen: Wer das frühere `--asset` nimmt, soll erfahren, was stattdessen gilt.
    if (values.asset !== undefined) {
      throw usageError(
        "set promote has no --asset any more: a candidate goes into an existing asset only as the agent's favorite (kiste set favorite <project/set> <number>, into the set's target) or as a human's pick. To keep candidates as an asset of their own, use --new <name>. Nothing was kept.",
      );
    }
    const [refArg, ...numberArgs] = positionals;
    if (refArg === undefined || numberArgs.length === 0) {
      throw usageError(
        "set promote takes the candidate set (project/set) and at least one candidate number.",
      );
    }
    const ref = parseRef(refArg);
    const numbers = parseNumbers(numberArgs);
    const name = stringOption(values, "new");
    if (name === undefined) {
      throw usageError("Say how to name the new asset: --new <name>.");
    }
    if (name.trim() === "") throw usageError("--new needs a name.");
    const givenKey = stringOption(values, "idempotency-key");
    const key = checkIdempotencyKey(givenKey ?? newIdempotencyKey());

    const connection = await resolveConnection(ctx);
    const { server } = connection;
    const client = createApiClient(ctx, connection);
    const set = await resolveCandidateSet(server, client, ref);
    // Alle Nummern prüfen, bevor etwas behalten wird.
    const ids = await candidateIds(server, client, set, numbers);
    const target = { kind: "new-asset" as const, name };

    try {
      const result = await client.promoteCandidates(
        set.id,
        { ids, target },
        { signal: ctx.rt.signal, retries: UPLOAD_RETRIES, idempotencyKey: key },
      );
      const versions = result.versions.map((v) => v.number);
      ctx.out.result(
        result,
        `Kept ${numbers.length === 1 ? "candidate" : "candidates"} ${numbers.join(", ")} of ${plain(set.ref)} as ${plain(result.asset.ref)}, ${versions.length === 1 ? "version" : "versions"} ${versions.join(", ")}.`,
      );
    } catch (err) {
      const failure = explainNotFound(
        describeFailure(server, err),
        `Candidate set ${set.ref} not found.`,
      );
      // Ohne Antwort weiß niemand, ob der Server behalten hat: Wer es noch einmal versucht, nimmt denselben Schlüssel
      // (sonst käme „schon behalten“, obwohl es gelang).
      if (givenKey === undefined && outcomeUnknown(err, failure)) {
        throw withHint(
          failure,
          `Run the same command again with --idempotency-key ${key} to be sure nothing is kept twice.`,
        );
      }
      throw failure;
    }
  },
};
