// Der Start (ADR 0029, Abschnitt 2): Projektwand, „Fragen an dich“ und „Bei Claude“. Hier liegt, was sich ohne React prüfen
// lässt; die Darstellung steht unter `components/start/`.
import type { Project } from "@kiste/api";
import type { InboxEntry } from "@/lib/inbox";
import { inventoryTotal, type StateCounts } from "@/lib/inventory";

/** Was die alten Adressen des Eingangs kannten (`?side=`, `?project=`, `?type=`, `?entry=`). */
const LEGACY_KEYS = ["side", "project", "type", "entry"] as const;

/** Text aus der Adresse; `?entry=2024/x` liest der Router als Text, eine Zahl allein auch als Zahl. */
function text(value: unknown) {
  const s = typeof value === "string" || typeof value === "number" ? String(value).trim() : "";
  return s || undefined;
}

/**
 * Wohin eine alte Adresse des Eingangs führt (ADR 0029, Abschnitt 1): `?entry=<projekt>/<asset>` auf die Seite dieses
 * Assets (ein Set leitet die Asset-Seite weiter auf seine Seite), jede andere Adresse mit einem Schlüssel des Eingangs auf
 * den Start ohne ihn. `undefined`: Die Adresse bleibt, wie sie ist.
 */
export function legacyStartTarget(
  search: Record<string, unknown>,
):
  | { to: "/p/$project/a/$asset"; params: { project: string; asset: string } }
  | { to: "/" }
  | undefined {
  const [project, asset, ...rest] = text(search.entry)?.split("/") ?? [];
  if (project && asset && rest.length === 0) {
    return { to: "/p/$project/a/$asset", params: { project, asset } };
  }
  return LEGACY_KEYS.some((key) => key in search) ? { to: "/" } : undefined;
}

/** Gründe, die in den Kommentaren eines Assets stehen (ein erledigter Thread, eine Erwähnung, ein offener Thread). */
const COMMENT_REASONS: ReadonlySet<InboxEntry["reasons"][number]> = new Set([
  "fix_reported",
  "mentioned",
  "open_thread",
]);

/**
 * Die Adresse der Asset-Seite für einen Eintrag (ADR 0029, Abschnitt 6): Wartet er wegen eines Kommentars, öffnet sie den
 * Reiter „Kommentare“, sonst „Details“ (ohne Angabe).
 */
export const entrySearch = (entry: Pick<InboxEntry, "reasons">): { tab?: "comments" } =>
  entry.reasons.some((reason) => COMMENT_REASONS.has(reason)) ? { tab: "comments" } : {};

/** Eine Kachel der Projektwand: das Projekt mit seinen Zahlen und der Zahl der neuen Assets (`useProjectNew`). */
export type WallProject = {
  project: Project;
  counts: StateCounts;
  synced: boolean;
  /** Neue Assets, wie „Durchgang starten · n“ sie nennt (ein zurückgehaltenes „Alles gesehen“ zählt schon). */
  fresh: number;
};

/** Die Wand: Projekte mit Assets, die meisten neuen zuerst, dann die größten, dann nach Name. */
export function wallOrder(items: readonly WallProject[]): WallProject[] {
  return items
    .filter((item) => inventoryTotal(item.counts) > 0)
    .sort(
      (a, b) =>
        b.fresh - a.fresh ||
        inventoryTotal(b.counts) - inventoryTotal(a.counts) ||
        a.project.name.localeCompare(b.project.name),
    );
}

/** Die Einträge einer Liste nach Projekt, in der Reihenfolge, in der die Projekte zuerst vorkommen (jüngste Änderung). */
export function groupByProject(entries: readonly InboxEntry[]) {
  const groups = new Map<
    string,
    { projectId: string; projectSlug: string; entries: InboxEntry[] }
  >();
  for (const entry of entries) {
    const group = groups.get(entry.projectId);
    if (group) group.entries.push(entry);
    else
      groups.set(entry.projectId, {
        projectId: entry.projectId,
        projectSlug: entry.projectSlug,
        entries: [entry],
      });
  }
  return [...groups.values()];
}
