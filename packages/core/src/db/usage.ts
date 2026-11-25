// „Im Spiel“ (F-15, ADR 0023): `kiste sync` meldet je Projekt die vollständige Liste aus `kiste.json` im Repo des
// Verbrauchers; Kiste ersetzt damit die alte und führt je Pfad, seit wann und bis wann welche Version benutzt wurde.
import { and, eq, inArray, isNull } from "drizzle-orm";
import { type AuditContext, DomainError, newId, type UsageState } from "../index.ts";
import { projectTarget, recordAudit } from "./audit.ts";
import { getProject } from "./catalog.ts";
import type { Conn } from "./index.ts";
import { assets, projects, usage, versions } from "./schema.ts";

/** Höchstens so viele Einträge je Sync. */
export const USAGE_MAX_ENTRIES = 10_000;
/** Höchstens so lang ist ein Pfad. */
export const USAGE_PATH_MAX_LENGTH = 1024;

/** Ein Eintrag aus `kiste.json`: `asset` ist der Slug im Projekt, `path` relativ zur Datei mit `/`. */
export type UsageEntry = { asset: string; version: number; path: string; modified?: boolean };

/** Ergebnis eines Syncs: Pfade neu (oder auf eine andere Version), entfernt, nur `modified` geändert, unverändert. */
export type UsageSyncResult = {
  added: number;
  removed: number;
  changed: number;
  unchanged: number;
  syncedAt: Date;
};

/** Was ein Asset über „im Spiel“ weiß: Zustand und die Versionen im Spiel (aufsteigend). */
export type AssetUsage = { state: UsageState; versions: number[]; modified: boolean };

/** Ein Pfad ist relativ, mit `/`, ohne `.`/`..`-Teile und ohne Steuerzeichen. */
function validPath(path: string): boolean {
  return (
    path.length > 0 &&
    path.length <= USAGE_PATH_MAX_LENGTH &&
    !path.startsWith("/") &&
    !path.includes("\\") &&
    !/^[A-Za-z]:/.test(path) &&
    // biome-ignore lint/suspicious/noControlCharactersInRegex: genau die sollen abgelehnt werden
    !/[\u0000-\u001f\u007f]/.test(path) &&
    path.split("/").every((part) => part !== "" && part !== "." && part !== "..")
  );
}

/**
 * Ersetzt die Liste „im Spiel“ eines Projekts durch `entries` (ADR 0023), in einer Transaktion. Ein Pfad mit derselben
 * Version bleibt (nur `modified` kann sich ändern); eine andere Version an einem Pfad schließt die alte Zeile und beginnt
 * eine neue; Pfade, die fehlen, bekommen `until`. Dieselbe Liste zweimal ändert nichts außer `usage_synced_at`.
 * Unbekannte Assets oder Versionen, Kandidaten-Sets, doppelte oder ungültige Pfade: `invalid` mit den Einträgen in
 * `details.entries`, und nichts wird geschrieben. `usage.synced` nur, wenn sich etwas ändert.
 */
export function syncUsage(
  db: Conn,
  project: string,
  entries: UsageEntry[],
  options: { allowed?: readonly string[]; audit?: AuditContext } = {},
): UsageSyncResult {
  if (entries.length > USAGE_MAX_ENTRIES) {
    throw new DomainError("invalid", `Höchstens ${USAGE_MAX_ENTRIES} Einträge je Sync`);
  }
  return db.transaction((tx) => {
    const { id: projectId } = getProject(tx, project, options.allowed);
    const slugs = [...new Set(entries.map((e) => e.asset))];
    const found = new Map<string, string>(); // `slug#nummer` → Version
    const assetOfVersion = new Map<string, string>();
    for (let i = 0; i < slugs.length; i += 500) {
      const rows = tx
        .select({
          slug: assets.slug,
          assetId: assets.id,
          versionId: versions.id,
          number: versions.number,
        })
        .from(assets)
        .innerJoin(versions, eq(versions.assetId, assets.id))
        .where(
          and(
            eq(assets.projectId, projectId),
            eq(assets.kind, "asset"),
            // Im Papierkorb zählt es als unbekannt: Es darf nicht wieder ins Spiel (ADR 0024).
            isNull(assets.deletedAt),
            inArray(assets.slug, slugs.slice(i, i + 500)),
          ),
        )
        .all();
      for (const r of rows) {
        found.set(`${r.slug}#${r.number}`, r.versionId);
        assetOfVersion.set(r.versionId, r.assetId);
      }
    }

    const problems: { path: string; asset: string; version: number; reason: string }[] = [];
    const wanted = new Map<string, { versionId: string; modified: boolean }>();
    for (const e of entries) {
      const versionId = found.get(`${e.asset}#${e.version}`);
      const reason = !validPath(e.path)
        ? "invalid_path"
        : wanted.has(e.path)
          ? "duplicate_path"
          : versionId === undefined
            ? "unknown_version"
            : undefined;
      if (reason || versionId === undefined) {
        problems.push({ path: e.path, asset: e.asset, version: e.version, reason: reason ?? "" });
        continue;
      }
      wanted.set(e.path, { versionId, modified: e.modified ?? false });
    }
    if (problems.length > 0) {
      throw new DomainError("invalid", "Einträge passen nicht zum Projekt", "invalid_usage", {
        entries: problems.slice(0, 100),
      });
    }

    const now = new Date();
    const open = tx
      .select()
      .from(usage)
      .where(and(eq(usage.projectId, projectId), isNull(usage.until)))
      .all();
    const close = (id: string) =>
      tx.update(usage).set({ until: now }).where(eq(usage.id, id)).run();
    const counts = { added: 0, removed: 0, changed: 0, unchanged: 0 };
    for (const row of open) {
      const next = wanted.get(row.path);
      if (!next) {
        close(row.id);
        counts.removed++;
      } else if (next.versionId !== row.versionId) {
        close(row.id); // die neue Zeile entsteht unten
      } else {
        wanted.delete(row.path);
        if (next.modified !== row.modified) {
          tx.update(usage).set({ modified: next.modified }).where(eq(usage.id, row.id)).run();
          counts.changed++;
        } else {
          counts.unchanged++;
        }
      }
    }
    for (const [path, { versionId, modified }] of wanted) {
      tx.insert(usage)
        .values({
          id: newId(),
          projectId,
          assetId: assetOfVersion.get(versionId) ?? "",
          versionId,
          path,
          modified,
          since: now,
        })
        .run();
      counts.added++;
    }
    tx.update(projects).set({ usageSyncedAt: now }).where(eq(projects.id, projectId)).run();
    if (counts.added + counts.removed + counts.changed > 0) {
      recordAudit(tx, options.audit, () => ({
        action: "usage.synced",
        ...projectTarget(tx, projectId),
        details: { added: counts.added, removed: counts.removed, changed: counts.changed },
      }));
    }
    return { ...counts, syncedAt: now };
  });
}

/** Zustand „im Spiel“ je Asset, eine Abfrage für alle; Assets ohne Zeilen fehlen (`never`). */
export function usageOf(db: Conn, assetIds: string[]): Map<string, AssetUsage> {
  const result = new Map<string, AssetUsage>();
  if (assetIds.length === 0) return result;
  const rows = db
    .select({
      assetId: usage.assetId,
      number: versions.number,
      until: usage.until,
      modified: usage.modified,
    })
    .from(usage)
    .innerJoin(versions, eq(versions.id, usage.versionId))
    .where(inArray(usage.assetId, assetIds))
    .all();
  for (const r of rows) {
    const entry = result.get(r.assetId) ?? { state: "left_game", versions: [], modified: false };
    if (r.until === null) {
      entry.state = "in_game";
      if (!entry.versions.includes(r.number)) entry.versions.push(r.number);
      entry.modified ||= r.modified;
    }
    result.set(r.assetId, entry);
  }
  for (const entry of result.values()) entry.versions.sort((a, b) => a - b);
  return result;
}

/** Eine Zeile „im Spiel“ eines Assets, für die Detailansicht und `get_asset`. */
export type UsageRow = {
  version: number;
  path: string;
  modified: boolean;
  since: Date;
  until: Date | null;
};

/** Alle Zeilen eines Assets, die offenen zuerst, sonst die jüngsten zuerst; dazu der letzte Sync seines Projekts. */
export function assetUsage(db: Conn, assetId: string) {
  const rows = db
    .select({
      version: versions.number,
      path: usage.path,
      modified: usage.modified,
      since: usage.since,
      until: usage.until,
    })
    .from(usage)
    .innerJoin(versions, eq(versions.id, usage.versionId))
    .where(eq(usage.assetId, assetId))
    .all()
    .sort(
      (a, b) =>
        Number(a.until !== null) - Number(b.until !== null) ||
        (b.until?.getTime() ?? 0) - (a.until?.getTime() ?? 0) ||
        b.since.getTime() - a.since.getTime(),
    );
  const synced = db
    .select({ at: projects.usageSyncedAt })
    .from(assets)
    .innerJoin(projects, eq(projects.id, assets.projectId))
    .where(eq(assets.id, assetId))
    .get();
  return { items: rows satisfies UsageRow[], syncedAt: synced?.at ?? null };
}
