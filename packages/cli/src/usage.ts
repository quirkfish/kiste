// Die Liste „im Spiel“ eines Repos (ADR 0023, 0026): die Dateien aus `kiste.json` prüfen und je Projekt mit
// `PUT /projects/{project}/usage` melden, für `kiste sync` und `kiste init --name`.

import { resolve } from "node:path";
import type { KisteClient } from "@kiste/api";
import { type Connection, call, describeFailure } from "./connection.ts";
import { type Manifest, type ManifestEntry, sha256Of } from "./manifest.ts";

export type UsageEntry = { asset: string; version: number; path: string; modified: boolean };
export type UsageResult = {
  added: number;
  removed: number;
  changed: number;
  unchanged: number;
  syncedAt: string;
};

/** Was die Prüfung an einer Datei aus `kiste.json` findet. */
export type CheckedEntry = ManifestEntry & { state: "ok" | "modified" | "missing" };

export type CheckedManifest = {
  /** Die Einträge, deren Datei es gibt (`ok` oder `modified`). */
  kept: CheckedEntry[];
  /** Pfade fehlender Dateien: Sie fallen aus `kiste.json` und gelten nicht mehr als im Spiel. */
  missing: string[];
  /** Pfade von Dateien, deren SHA-256 nicht zu ihrer Version passt: Sie bleiben im Spiel, als geändert gemeldet. */
  modified: string[];
  /** Je Projekt die vollständige Liste; Projekte, an die schon gemeldet wurde (`projects`), auch leer. */
  byProject: Map<string, UsageEntry[]>;
};

/** Prüft jede Datei aus `kiste.json` (`file`) und stellt die Listen je Projekt zusammen, wie `kiste sync` sie meldet. */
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

/** Ein Projekt, das das Token nicht erreicht: Status und Code des Servers. */
export type UsageSkip = { status: number; code: string | undefined };

export type UsageReport = { ok: true; result: UsageResult } | ({ ok: false } & UsageSkip);

/** Was bei einem übersprungenen Projekt zu tun ist. */
export const SKIP_REMEDY =
  "Give the token access to the project (scope write, role editor or above), or take the project and its entries out of kiste.json.";

/** „HTTP 403 insufficient_scope“: Status und Code des Servers für die Meldung. */
export const describeSkip = (skip: UsageSkip) =>
  `HTTP ${skip.status}${skip.code ? ` ${skip.code}` : ""}`;

/**
 * Meldet die Liste des Verbrauchers an ein Projekt. Antwortet der Server mit 404 oder 403, erreicht das Token das
 * Projekt nicht: übersprungen, mit Status und Code. Jeder andere Fehler wird geworfen.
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
