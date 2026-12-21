// Shared helpers for the commands that work with an asset or a candidate set (`push`, `pull`, `show`, `status`,
// `comment`, `set`): resolve the reference `project/asset` and turn a 404 into an understandable message.
import type { Asset, KisteClient } from "@quirkfish/kiste-api";
import { call } from "./connection.ts";
import { CliError, usageError } from "./errors.ts";

/** A reference `project/asset`: two non-empty parts, one slash. */
export function parseRef(ref: string | undefined): string {
  if (ref === undefined || !/^[^/\s]+\/[^/\s]+$/.test(ref)) {
    throw usageError(
      `Expected an asset reference like "project/asset"${ref === undefined ? "" : `, not "${ref}"`}.`,
    );
  }
  return ref;
}

/**
 * A 404 with a message of its own: the server's sentence often only says "not found". Everything else passes through
 * unchanged.
 */
export function explainNotFound<E>(err: E, message: string): E | CliError {
  return err instanceof CliError && err.code === "not_found" ? err.with("not_found", message) : err;
}

/**
 * The asset for `project/asset` (`GET /assets/by-ref`). This is also the way to candidate sets (`kind`), and a token
 * that may not see the project gets the same 404 as for an asset that does not exist.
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
 * The candidate set for `project/set`: the counterpart of `push`, which rejects a set. `set …` works only on sets; a
 * normal asset shares the namespace with them, and `set add` would not create candidates on it.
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

/** The requested version number, otherwise the asset's current one; an asset without a current version needs one given. */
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
