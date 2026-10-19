// Gemeinsame Hilfen der Befehle, die mit einem Asset oder Kandidaten-Set arbeiten (`push`, `pull`, `show`, `status`,
// `comment`, `set`): die Referenz `projekt/asset` auflösen und aus 404 eine verständliche Meldung machen.
import type { Asset, KisteClient } from "@kiste/api";
import { call } from "./connection.ts";
import { CliError, usageError } from "./errors.ts";

/** Eine Referenz `projekt/asset`: zwei nicht leere Teile, ein Schrägstrich. */
export function parseRef(ref: string | undefined): string {
  if (ref === undefined || !/^[^/\s]+\/[^/\s]+$/.test(ref)) {
    throw usageError(
      `Expected an asset reference like "project/asset"${ref === undefined ? "" : `, not "${ref}"`}.`,
    );
  }
  return ref;
}

/**
 * Ein 404 mit eigener Meldung: Der Satz des Servers ist Deutsch und sagt oft nur „nicht gefunden“. Alles andere geht
 * unverändert weiter.
 */
export function explainNotFound<E>(err: E, message: string): E | CliError {
  return err instanceof CliError && err.code === "not_found"
    ? new CliError("not_found", message)
    : err;
}

/**
 * Das Asset zu `projekt/asset` (`GET /assets/by-ref`). Das ist auch der Weg zu Kandidaten-Sets (`kind`), und ein
 * Token, das das Projekt nicht sehen darf, bekommt dasselbe 404 wie bei einem Asset, das es nicht gibt.
 */
export async function resolveAsset(
  server: string,
  client: KisteClient,
  ref: string,
): Promise<Asset> {
  try {
    return await call(server, client.api.GET("/assets/by-ref", { params: { query: { ref } } }));
  } catch (err) {
    throw explainNotFound(
      err,
      `Asset ${ref} not found. Check the reference (project/asset) and that your token may use the project.`,
    );
  }
}

/**
 * Das Kandidaten-Set zu `projekt/set`: das Gegenstück zu `push`, das ein Set ablehnt. `set …` arbeitet nur an Sets; ein
 * normales Asset teilt sich den Namensraum mit ihnen, und an ihm legte `set add` keine Kandidaten an.
 */
export async function resolveCandidateSet(
  server: string,
  client: KisteClient,
  ref: string,
): Promise<Asset> {
  const asset = await resolveAsset(server, client, ref);
  if (asset.kind !== "candidate_set") {
    throw new CliError(
      "not_a_candidate_set",
      `${asset.ref} is an asset, not a candidate set. "kiste set" works on candidate sets only; add a version to an asset with "kiste push".`,
    );
  }
  return asset;
}

/** Die gewünschte Versionsnummer, sonst die aktuelle des Assets; ein Asset ohne aktuelle Version braucht eine Angabe. */
export function versionNumber(asset: Asset, requested: number | undefined): number {
  if (requested !== undefined) return requested;
  if (asset.currentVersion === null) {
    throw new CliError(
      "no_version",
      `${asset.ref} has no current version${asset.kind === "candidate_set" ? " (it is a candidate set)" : ""}. Pass --version <n>.`,
    );
  }
  return asset.currentVersion;
}
