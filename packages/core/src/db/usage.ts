// "In game" (F-15, ADR 0023): `kiste sync` reports the complete list from `kiste.json` in the consumer's repo per
// project; Kiste replaces the old one with it and records per path since when and until when which version was used.
// Each consumer (the name from `kiste.json`, ADR 0026) has its own list per project; an asset's state applies across
// all consumers.
import { and, asc, count, eq, inArray, isNull, min } from "drizzle-orm";
import {
  AUDIT_USAGE_ASSETS_MAX,
  type AuditContext,
  DomainError,
  newId,
  USAGE_DEFAULT_CONSUMER,
  type UsageState,
  validConsumer,
} from "../index.ts";
import { projectTarget, recordAudit } from "./audit.ts";
import { getProject } from "./catalog.ts";
import type { Conn } from "./index.ts";
import { assets, projects, usage, versions } from "./schema.ts";

/**
 * The assets among `assetIds` that no consumer of the project uses anymore (no open row left): they lost the "in game"
 * protection (ADR 0023). As slugs, sorted, at most `AUDIT_USAGE_ASSETS_MAX`, plus the count of all, for the audit log
 * (issue #36): whoever empties a list shows up with what it lifted.
 */
function leftGame(tx: Conn, assetIds: Iterable<string>) {
  const ids = [...new Set(assetIds)];
  const left: string[] = [];
  for (let i = 0; i < ids.length; i += 500) {
    const chunk = ids.slice(i, i + 500);
    const still = new Set(
      tx
        .select({ assetId: usage.assetId })
        .from(usage)
        .where(and(inArray(usage.assetId, chunk), isNull(usage.until)))
        .all()
        .map((r) => r.assetId),
    );
    const gone = chunk.filter((id) => !still.has(id));
    if (gone.length === 0) continue;
    left.push(
      ...tx
        .select({ slug: assets.slug })
        .from(assets)
        .where(inArray(assets.id, gone))
        .all()
        .map((r) => r.slug),
    );
  }
  left.sort();
  return { leftGame: left.slice(0, AUDIT_USAGE_ASSETS_MAX), leftGameCount: left.length };
}

/** At most this many entries per sync. */
export const USAGE_MAX_ENTRIES = 10_000;
/** A path is at most this long. */
export const USAGE_PATH_MAX_LENGTH = 1024;

/** An entry from `kiste.json`: `asset` is the slug in the project, `path` relative to the file with `/`. */
export type UsageEntry = { asset: string; version: number; path: string; modified?: boolean };

/** Result of a sync: paths new (or to another version), removed, only `modified` changed, unchanged. */
export type UsageSyncResult = {
  /** The consumer whose list was replaced. */
  consumer: string;
  added: number;
  removed: number;
  changed: number;
  unchanged: number;
  syncedAt: Date;
};

/** What an asset knows about "in game": state and the versions in game (ascending). */
export type AssetUsage = { state: UsageState; versions: number[]; modified: boolean };

/** A path is relative, with `/`, without `.`/`..` parts and without control characters. */
function validPath(path: string): boolean {
  return (
    path.length > 0 &&
    path.length <= USAGE_PATH_MAX_LENGTH &&
    !path.startsWith("/") &&
    !path.includes("\\") &&
    !/^[A-Za-z]:/.test(path) &&
    // biome-ignore lint/suspicious/noControlCharactersInRegex: exactly these are to be rejected
    !/[\u0000-\u001f\u007f]/.test(path) &&
    path.split("/").every((part) => part !== "" && part !== "." && part !== "..")
  );
}

/**
 * Replaces the "in game" list of consumer `options.consumer` (default `default`, ADR 0026) in a project with `entries`
 * (ADR 0023), in one transaction; the lists of other consumers stay as they are. A path with the same version stays
 * (only `modified` can change); another version at a path closes the old row and starts a new one; missing paths get
 * `until`. The same list twice changes nothing except `usage_synced_at`. Unknown assets or versions, candidate sets,
 * duplicate or invalid paths: `invalid` with the entries in `details.entries`, and nothing is written; an invalid name
 * is `invalid` too. `usage.synced` (with the consumer) only if something changes.
 */
export function syncUsage(
  db: Conn,
  project: string,
  entries: UsageEntry[],
  options: { consumer?: string; allowed?: readonly string[]; audit?: AuditContext } = {},
): UsageSyncResult {
  const consumer = options.consumer ?? USAGE_DEFAULT_CONSUMER;
  if (!validConsumer(consumer)) {
    throw new DomainError(
      "invalid",
      "The consumer name is lowercase, from a–z, 0–9 and -, 1 to 64 characters",
    );
  }
  if (entries.length > USAGE_MAX_ENTRIES) {
    throw new DomainError("invalid", `At most ${USAGE_MAX_ENTRIES} entries per sync`);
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
            // In the trash it counts as unknown: it must not go back into the game (ADR 0024).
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
      throw new DomainError("invalid", "Entries do not match the project", "invalid_usage", {
        entries: problems.slice(0, 100),
      });
    }

    const now = new Date();
    const open = tx
      .select()
      .from(usage)
      .where(and(eq(usage.projectId, projectId), eq(usage.consumer, consumer), isNull(usage.until)))
      .all();
    const close = (id: string) =>
      tx.update(usage).set({ until: now }).where(eq(usage.id, id)).run();
    const counts = { added: 0, removed: 0, changed: 0, unchanged: 0 };
    /** Assets with a closed row: whether they are still in the game is known only after the inserts below. */
    const closedAssets: string[] = [];
    for (const row of open) {
      const next = wanted.get(row.path);
      if (!next) {
        close(row.id);
        closedAssets.push(row.assetId);
        counts.removed++;
      } else if (next.versionId !== row.versionId) {
        close(row.id); // the new row is created below
        closedAssets.push(row.assetId);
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
          consumer,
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
        details: {
          consumer,
          added: counts.added,
          removed: counts.removed,
          changed: counts.changed,
          // An emptied list lifts the "in game" protection of everything it held (issue #36).
          emptied: open.length > 0 && entries.length === 0,
          ...leftGame(tx, closedAssets),
        },
      }));
    }
    return { consumer, ...counts, syncedAt: now };
  });
}

/**
 * "In game" state per asset across all consumers (ADR 0026), one query for all: `in_game` with an open row of any
 * consumer, otherwise `left_game`; assets without rows are missing (`never`).
 */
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

/** An "in game" row of an asset, for the detail view and `get_asset`. */
export type UsageRow = {
  consumer: string;
  version: number;
  path: string;
  modified: boolean;
  since: Date;
  until: Date | null;
};

/** All rows of an asset, open ones first, otherwise newest first; plus the last sync of its project. */
export function assetUsage(db: Conn, assetId: string) {
  const rows = db
    .select({
      consumer: usage.consumer,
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

/** A consumer of a project with open rows: how many, and since when (the oldest open one). */
export type UsageConsumer = { consumer: string; files: number; since: Date };

/** The consumers of a project with at least one open row, by name (ADR 0026, section 6). */
export function listConsumers(
  db: Conn,
  project: string,
  allowed?: readonly string[],
): UsageConsumer[] {
  const { id: projectId } = getProject(db, project, allowed);
  return db
    .select({ consumer: usage.consumer, files: count(), since: min(usage.since) })
    .from(usage)
    .where(and(eq(usage.projectId, projectId), isNull(usage.until)))
    .groupBy(usage.consumer)
    .orderBy(asc(usage.consumer))
    .all()
    .map((r) => ({ consumer: r.consumer, files: r.files, since: r.since ?? new Date(0) }));
}

/**
 * Unregisters a consumer (ADR 0026, section 6): closes its open rows in the project, in one transaction. Without an open
 * row (also with an invalid name) it is unknown: `not_found`. No sync, so `usage_synced_at` stays. Audit
 * `usage.consumer_removed`.
 */
export function removeConsumer(
  db: Conn,
  project: string,
  consumer: string,
  options: { allowed?: readonly string[]; audit?: AuditContext } = {},
): { closed: number } {
  return db.transaction((tx) => {
    const { id: projectId } = getProject(tx, project, options.allowed);
    const closedRows = validConsumer(consumer)
      ? tx
          .update(usage)
          .set({ until: new Date() })
          .where(
            and(eq(usage.projectId, projectId), eq(usage.consumer, consumer), isNull(usage.until)),
          )
          .returning({ assetId: usage.assetId })
          .all()
      : [];
    const closed = closedRows.length;
    if (closed === 0) {
      throw new DomainError("not_found", `Consumer "${consumer}" reports nothing here`);
    }
    recordAudit(tx, options.audit, () => ({
      action: "usage.consumer_removed",
      ...projectTarget(tx, projectId),
      details: {
        consumer,
        closed,
        ...leftGame(
          tx,
          closedRows.map((r) => r.assetId),
        ),
      },
    }));
    return { closed };
  });
}
