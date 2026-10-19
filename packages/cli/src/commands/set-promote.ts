import { type Asset, type KisteClient, newIdempotencyKey } from "@kiste/api";
import { CANDIDATES_PER_REQUEST } from "@kiste/core";
import { explainNotFound, parseRef, resolveAsset, resolveCandidateSet } from "../assets.ts";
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
    throw usageError(`At most ${CANDIDATES_PER_REQUEST} candidates can be promoted at once.`);
  }
  return numbers;
}

/** Die Seitengröße von `GET /candidate-sets/{id}`, höchstens. */
const CANDIDATES_PAGE_SIZE = 200;

/**
 * Die IDs der Kandidaten zu ihren Nummern: Die Übernahme braucht IDs, die Kommandozeile kennt Nummern. Blättert durch
 * das Set (nach Nummer sortiert, 200 je Seite), bis alle gefunden sind. Eine unbekannte Nummer ist ein Aufruffehler,
 * und es ist noch nichts übernommen.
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
      `${set.ref} has no candidate ${unknown.join(", ")}. Nothing was promoted. The numbers are in the output of "kiste show ${set.ref}".`,
    );
  }
  // In der Reihenfolge der Kommandozeile: So werden die Kandidaten zu Versionen.
  return numbers.map((n) => found.get(n) ?? "");
}

/**
 * Das Asset, an das Kandidaten als neue Versionen gehen: ein Asset (kein Set) im Projekt des Sets. Der Server prüft es
 * ebenfalls, aber hier ist die Meldung verständlich, und es ist noch nichts übernommen.
 */
async function existingTarget(
  server: string,
  client: KisteClient,
  set: Asset,
  ref: string,
): Promise<{ kind: "new-version"; assetId: string }> {
  const asset = await resolveAsset(server, client, ref);
  if (asset.kind !== "asset") {
    throw new CliError(
      "candidate_set",
      `${asset.ref} is a candidate set, not an asset: candidates are promoted to assets. Nothing was promoted.`,
    );
  }
  if (asset.projectId !== set.projectId) {
    throw new CliError(
      "wrong_project",
      `${asset.ref} is in another project than ${set.ref}: candidates can only be promoted within their project. Nothing was promoted.`,
    );
  }
  return { kind: "new-version", assetId: asset.id };
}

export const setPromote: Subcommand = {
  name: "promote",
  help: [
    "set promote <project/set> <number…> (--new <name> | --asset <project/asset>) [--idempotency-key <key>]",
    "  Promote candidates, given by their numbers in the set, to a new asset or as new versions of an existing one.",
    optionsHelp([
      ["--new <name>", "Create a new asset with this name in the project of the set"],
      [
        "--asset <project/asset>",
        "Add them as new versions of this asset (same project as the set)",
      ],
      [
        "--idempotency-key <key>",
        "Make the call safe to repeat: after a failure without an answer, run the same command with the\nsame key and nothing is promoted twice (default: a random key per run, named in the error message\nwhen it matters)",
      ],
    ]),
    "  Several candidates become versions in the order given; each can be promoted once. The candidate numbers are",
    '  the version numbers of "kiste show <set>" and the # of "kiste feedback". With --json the output is',
    "  {asset, versions}.",
  ].join("\n"),
  options: {
    new: { type: "string" },
    asset: { type: "string" },
    "idempotency-key": { type: "string" },
  },
  async run(ctx, { values, positionals }) {
    const [refArg, ...numberArgs] = positionals;
    if (refArg === undefined || numberArgs.length === 0) {
      throw usageError(
        "set promote takes the candidate set (project/set) and at least one candidate number.",
      );
    }
    const ref = parseRef(refArg);
    const numbers = parseNumbers(numberArgs);
    const name = stringOption(values, "new");
    const targetRef = stringOption(values, "asset");
    if ((name === undefined) === (targetRef === undefined)) {
      throw usageError(
        "Say where the candidates go: --new <name> for a new asset, or --asset <project/asset> for new versions of one.",
      );
    }
    if (name !== undefined && name.trim() === "") throw usageError("--new needs a name.");
    const destination =
      name !== undefined
        ? { kind: "new" as const, name }
        : { kind: "existing" as const, ref: parseRef(targetRef) };
    const givenKey = stringOption(values, "idempotency-key");
    const key = checkIdempotencyKey(givenKey ?? newIdempotencyKey());

    const connection = await resolveConnection(ctx);
    const { server } = connection;
    const client = createApiClient(ctx, connection);
    const set = await resolveCandidateSet(server, client, ref);
    // Alles prüfen, bevor etwas übernommen wird: Nummern und Ziel.
    const ids = await candidateIds(server, client, set, numbers);
    const target =
      destination.kind === "new"
        ? { kind: "new-asset" as const, name: destination.name }
        : await existingTarget(server, client, set, destination.ref);

    try {
      const result = await client.promoteCandidates(
        set.id,
        { ids, target },
        { signal: ctx.rt.signal, retries: UPLOAD_RETRIES, idempotencyKey: key },
      );
      const versions = result.versions.map((v) => v.number);
      ctx.out.result(
        result,
        `Promoted ${numbers.length === 1 ? "candidate" : "candidates"} ${numbers.join(", ")} of ${plain(set.ref)} to ${plain(result.asset.ref)} as ${versions.length === 1 ? "version" : "versions"} ${versions.join(", ")}.`,
      );
    } catch (err) {
      const failure = explainNotFound(
        describeFailure(server, err),
        `Candidate set ${set.ref} or the target asset not found.`,
      );
      // Ohne Antwort weiß niemand, ob der Server übernommen hat: Wer es noch einmal versucht, nimmt denselben Schlüssel
      // (sonst käme „schon übernommen“, obwohl es gelang).
      if (givenKey === undefined && outcomeUnknown(err, failure)) {
        throw withHint(
          failure,
          `Run the same command again with --idempotency-key ${key} to be sure nothing is promoted twice.`,
        );
      }
      throw failure;
    }
  },
};
