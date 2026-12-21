// The "in game" list of a repository (ADR 0023, 0026): check the files from `kiste.json` and report them per project
// with `PUT /projects/{project}/usage`, for `kiste sync` and `kiste init --name`.

import { resolve } from "node:path";
import type { KisteClient } from "@quirkfish/kiste-api";
import { type Connection, call, describeFailure } from "./connection.ts";
import { CliError } from "./errors.ts";
import { plain } from "./format.ts";
import { MANIFEST_NAME, type Manifest, type ManifestEntry, sha256Of } from "./manifest.ts";

export type UsageEntry = { asset: string; version: number; path: string; modified: boolean };
export type UsageResult = {
  added: number;
  removed: number;
  changed: number;
  unchanged: number;
  syncedAt: string;
};

/** What the check finds for a file from `kiste.json`. */
export type CheckedEntry = ManifestEntry & { state: "ok" | "modified" | "missing" };

export type CheckedManifest = {
  /** The entries whose file exists (`ok` or `modified`). */
  kept: CheckedEntry[];
  /** Paths of missing files: they drop out of `kiste.json` and no longer count as in game. */
  missing: string[];
  /** Paths of files whose SHA-256 does not match their version: they stay in game, reported as modified. */
  modified: string[];
  /** The complete list per project; projects already reported to (`projects`) even when empty. */
  byProject: Map<string, UsageEntry[]>;
};

/** Checks every file from `kiste.json` (`file`) and builds the lists per project, as `kiste sync` reports them. */
export async function checkManifest(file: string, manifest: Manifest): Promise<CheckedManifest> {
  const base = resolve(file, "..");
  const checked = await Promise.all(
    manifest.assets.map(async (e): Promise<CheckedEntry> => {
      const sha = await sha256Of(resolve(base, e.path)).catch(() => undefined);
      return {
        ...e,
        state: sha === undefined ? "missing" : sha === e.sha256 ? "ok" : "modified",
      };
    }),
  );
  const kept = checked.filter((e) => e.state !== "missing");
  const byProject = new Map<string, UsageEntry[]>(manifest.projects.map((p) => [p, []]));
  for (const e of kept) {
    const [project, asset] = e.ref.split("/") as [string, string];
    const list = byProject.get(project) ?? [];
    list.push({ asset, version: e.version, path: e.path, modified: e.state === "modified" });
    byProject.set(project, list);
  }
  return {
    kept,
    missing: checked.filter((e) => e.state === "missing").map((e) => e.path),
    modified: kept.filter((e) => e.state === "modified").map((e) => e.path),
    byProject,
  };
}

/** A project the token cannot reach: the server's status and code. */
export type UsageSkip = { status: number; code: string | undefined };

export type UsageReport = { ok: true; result: UsageResult } | ({ ok: false } & UsageSkip);

/** What to do about a skipped project. */
export const SKIP_REMEDY =
  "Give the token access to the project (scope write, role editor or above), or take the project and its entries out of kiste.json.";

/** "HTTP 403 insufficient_scope": the server's status and code for the message. */
export const describeSkip = (skip: UsageSkip) =>
  `HTTP ${skip.status}${skip.code ? ` ${skip.code}` : ""}`;

/**
 * Reports the consumer's list to a project. If the server answers 404 or 403, the token cannot reach the project:
 * skipped, with status and code. Any other error is thrown.
 */
export async function reportUsage(
  connection: Connection,
  client: KisteClient,
  project: string,
  consumer: string,
  entries: UsageEntry[],
): Promise<UsageReport> {
  const request = client.api.PUT("/projects/{project}/usage", {
    params: { path: { project } },
    body: { consumer, entries },
  });
  let result: Awaited<typeof request>;
  try {
    result = await request;
  } catch (err) {
    throw describeFailure(connection.server, err);
  }
  const { status } = result.response;
  if (status === 404 || status === 403) {
    const code = (result.error as { error?: { code?: unknown } } | undefined)?.error?.code;
    return { ok: false, status, code: typeof code === "string" ? code : undefined };
  }
  return { ok: true, result: await call(connection.server, Promise.resolve(result)) };
}

/**
 * The error when `sync` or `init --name` would empty a list or sign a consumer off without `--yes` (#25). `kiste.json`
 * comes with the repository, so a cloned one names the consumer and the projects: without the check, a stranger's file
 * could take every asset of a consumer out of the game, with the user's token. Nothing has been sent or written then.
 */
export function confirmationNeeded(
  what: string,
  details: { consumer: string; empty: string[]; signOff?: string },
): CliError {
  return new CliError(
    "confirm",
    `${what} Check that ${MANIFEST_NAME} is this repo's own and names it correctly (consumer ${plain(details.consumer)}), then run the command again with --yes. Nothing was reported.`,
    1,
    undefined,
    details,
  );
}

/** `moonbase, secret-project`, the projects for a message. */
export const projectList = (projects: string[]) => projects.map(plain).join(", ");
