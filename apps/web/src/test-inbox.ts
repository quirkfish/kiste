// Eingang des Fake-Servers (siehe `test-utils.tsx`): `GET /inbox` und `GET /inbox/counts` aus den Einträgen des Tests,
// seitenweise wie der Server (der Cursor ist hier die Zahl der gelieferten Einträge). Die Einträge sind in der Reihenfolge
// der Antwort anzugeben (neueste Änderung zuerst). Ein Asset, dessen Status sich seit dem Eintrag geändert hat (Freigeben,
// Verwerfen), wartet nicht mehr auf den Benutzer, es sei denn, ihn hält noch ein anderer Grund; ebenso ein Set, über das
// seither entschieden wurde (ADR 0020). Versionen in Prüfung und Läufe mit Favorit stehen unter „Vorgelegt“ (`pile`,
// ADR 0022) und verlassen sie durch eine Entscheidung oder einen eigenen Kommentar.

import type { Comment, SearchHit } from "@kiste/api";
import type { InboxSide } from "@kiste/core";
import type { InboxEntry } from "@/lib/inbox";

export type InboxState = { me?: InboxEntry[]; pile?: InboxEntry[]; agents?: InboxEntry[] };

const NOW = "2026-01-01T00:00:00.000Z";

/**
 * Eintrag mit Standardwerten: ein Bild, dessen erste Version (in Prüfung) dein Feedback als erledigt meldet
 * (`fix_reported`); `assetId` und `ref` folgen aus Projekt und Name.
 */
export function inboxEntry(
  projectSlug: string,
  name: string,
  fields: Partial<InboxEntry> = {},
): InboxEntry {
  const slug = name.toLowerCase().replace(/\W+/g, "-");
  const set = fields.kind === "candidate_set";
  return {
    kind: "asset",
    assetId: `a-${projectSlug}-${slug}`,
    ref: `${projectSlug}/${slug}`,
    projectId: `id-${projectSlug}`,
    projectSlug,
    slug,
    name,
    type: "image",
    currentVersion: set ? null : 1,
    // Bei Sets gibt es keinen Status.
    status: set ? null : "review",
    thumbnailSha256: null,
    reasons: [set ? "candidates" : "fix_reported"],
    since: NOW,
    changedAt: NOW,
    creator: null,
    counts: set ? { total: 1, kept: 0 } : null,
    ...fields,
  };
}

/**
 * `GET /inbox?side=&project=&limit=&cursor=` und `GET /inbox/counts`. Zwei Regeln des Servers kennt der Fake: Hat der
 * Benutzer an der Version, die sein Feedback als erledigt meldet, einen offenen Wurzelthread (sein Kommentar), gilt
 * `fix_reported` nicht mehr, und der Eintrag steht bei „Wartet auf Agenten“ (`open_thread`). So wandert ein Eintrag nach
 * einem Kommentar zwischen den Listen.
 */
export function inboxApi(
  data: {
    inbox: InboxState;
    assets: SearchHit[];
    comments: Comment[];
    me: { id: string };
    /** Die Sets (ID), über die entschieden ist. */
    decided: (setId: string) => boolean;
  },
  route: string,
  query: URLSearchParams,
) {
  if (route !== "GET /inbox" && route !== "GET /inbox/counts") return undefined;
  const commented = (entry: InboxEntry) =>
    data.comments.some(
      (c) =>
        c.assetId === entry.assetId &&
        c.parentId === null &&
        c.state === "open" &&
        c.author?.id === data.me.id &&
        c.version === entry.currentVersion,
    );
  // Archivierte Assets fallen aus jeder Liste, wie beim Server (`activeAssets`).
  const active = (entry: InboxEntry) =>
    !data.assets.find((a) => a.id === entry.assetId)?.archivedAt;
  const waiting = (side: InboxSide): InboxEntry[] => waitingAll(side).filter(active);
  const waitingAll = (side: InboxSide): InboxEntry[] => {
    const own = data.inbox[side] ?? [];
    if (side === "agents") {
      const known = new Set(own.map((entry) => entry.assetId));
      const moved = (data.inbox.me ?? []).filter(
        (entry) => entry.kind === "asset" && commented(entry) && !known.has(entry.assetId),
      );
      return [...moved.map((entry) => ({ ...entry, reasons: ["open_thread" as const] })), ...own];
    }
    return own
      .map((entry) => {
        const asset = data.assets.find((a) => a.id === entry.assetId);
        const decided = asset && entry.kind === "asset" && asset.status !== entry.status;
        // Freigeben, Verwerfen und ein eigener Kommentar beenden `fix_reported`; ein anderer Grund (eine Erwähnung) hält
        // den Eintrag.
        const gone = (reason: string) =>
          ((decided || commented(entry)) && (reason === "fix_reported" || reason === "review")) ||
          ((reason === "candidates" || reason === "set_open") && data.decided(entry.assetId));
        return { ...entry, reasons: entry.reasons.filter((reason) => !gone(reason)) };
      })
      .filter((entry) => entry.reasons.length > 0);
  };

  if (route === "GET /inbox/counts") {
    return Response.json({
      me: waiting("me").length,
      pile: waiting("pile").length,
      agents: waiting("agents").length,
    });
  }
  const project = query.get("project");
  const asked = query.get("side");
  const entries = waiting(asked === "agents" ? "agents" : asked === "pile" ? "pile" : "me").filter(
    (entry) => !project || entry.projectSlug === project || entry.projectId === project,
  );
  const start = Number(query.get("cursor") ?? 0);
  const limit = Number(query.get("limit") ?? 50);
  return Response.json({
    items: entries.slice(start, start + limit),
    nextCursor: start + limit < entries.length ? String(start + limit) : undefined,
  });
}
