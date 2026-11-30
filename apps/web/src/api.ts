import {
  type Candidate,
  type CandidateSetDetail,
  type Comment,
  createKisteClient,
  type RenditionList,
  unwrap,
} from "@kiste/api";
import {
  type AssetType,
  CAST_MAX_PAGE_SIZE,
  CAST_PAGE_SIZE,
  type CastState,
  COMMENTS_MAX_PAGE_SIZE,
  INBOX_PAGE_SIZE,
  type InboxSide,
} from "@kiste/core";
import { infiniteQueryOptions, type QueryClient, queryOptions } from "@tanstack/react-query";
import { type AssetSearch, searchParams } from "@/lib/asset-search";
import { type AuditSearch, auditParams } from "@/lib/audit";
import { awaitsThumbnails, THUMBNAIL_POLLS } from "@/lib/candidates";
import type { InboxCounts } from "@/lib/inbox";
import { type Origin, originLevels } from "@/lib/origin";

/**
 * Client für die API desselben Servers. Das Session-Cookie geht automatisch mit (fetch sendet Cookies
 * bei gleichem Origin); ändernde Requests tragen den `Origin`-Header, den der Server prüft (CSRF).
 */
export const client = createKisteClient({ baseUrl: window.location.origin });

/** Angemeldeter Benutzer oder `null`. Die Web-UI meldet sich per Session an, dort gibt es immer einen Benutzer. */
export const meQuery = queryOptions({
  queryKey: ["me"],
  queryFn: async () => {
    const result = await client.api.GET("/auth/me");
    return result.response.status === 401 ? null : unwrap(result).user;
  },
  staleTime: Number.POSITIVE_INFINITY,
});

/** Nur Pfade dieser App als Rücksprungziel, keine fremden Adressen (`//evil.example`). */
export function safeRedirect(target: string | undefined): string {
  return target && /^\/(?![/\\])/.test(target) ? target : "/";
}

/** Wurzel der Projekt-Queries; wer Projekte ändert, macht damit alle ungültig. */
export const PROJECTS_KEY = ["projects"] as const;

/**
 * Alle Projekte einschließlich archivierter. Seitenleiste und Übersicht filtern selbst, damit beide
 * einen Cache-Eintrag teilen und eine Änderung beide aktualisiert.
 */
export const projectsQuery = queryOptions({
  queryKey: [...PROJECTS_KEY, "list"],
  queryFn: async () =>
    unwrap(await client.api.GET("/projects", { params: { query: { archive: "all" } } })).items,
});

/** Ein Projekt per Slug; ein unbekanntes Projekt wirft einen `KisteApiError` mit Status 404. */
export const projectQuery = (slug: string) =>
  queryOptions({
    queryKey: [...PROJECTS_KEY, "detail", slug],
    queryFn: async () =>
      unwrap(await client.api.GET("/projects/{project}", { params: { path: { project: slug } } })),
  });

/** Wurzel der Asset-Queries (Suche und Listen); wer Assets ändert, macht damit alle ungültig. */
export const ASSETS_KEY = ["assets"] as const;

/** Treffer pro Anfrage: durch 2, 3, 4 und 6 teilbar, damit die letzte Zeile des Rasters voll ist. */
const SEARCH_PAGE_SIZE = 48;

/**
 * Assets nach Suchbegriff und Filtern, seitenweise per Cursor. Ein Wechsel der Filter ersetzt die Abfrage samt Seiten.
 */
export const assetSearchQuery = (search: AssetSearch) => {
  const params = searchParams(search);
  return infiniteQueryOptions({
    queryKey: [...ASSETS_KEY, "search", params],
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam, signal }) =>
      unwrap(
        await client.api.GET("/search", {
          params: { query: { ...params, limit: SEARCH_PAGE_SIZE, cursor: pageParam } },
          signal,
        }),
      ),
    getNextPageParam: (last) => last.nextCursor,
    // Ein Neuladen holt alle bisherigen Seiten nacheinander; bei vielen Seiten nicht bei jedem Fokus.
    staleTime: 30_000,
    refetchOnWindowFocus: false,
  });
};

/**
 * Ein Asset per Adresse (`projekt-slug/asset-slug`); ein unbekanntes wirft einen `KisteApiError` mit Status
 * 404. Liegt unter `ASSETS_KEY`, damit jede Änderung an Assets es mit auffrischt.
 */
export const assetQuery = (project: string, asset: string) =>
  queryOptions({
    queryKey: [...ASSETS_KEY, "detail", project, asset],
    queryFn: async ({ signal }) =>
      unwrap(
        await client.api.GET("/assets/by-ref", {
          params: { query: { ref: `${project}/${asset}` } },
          signal,
        }),
      ),
  });

/**
 * Alle Versionen eines Assets mit Dateien, Metadaten und Herkunft, älteste zuerst. 30 s lang gültig wie die einzelne
 * Version: Wer zur Detailseite zurückkehrt, bekommt die Liste sofort; Änderungen machen sie ungültig (`ASSETS_KEY`).
 */
export const versionsQuery = (assetId: string) =>
  queryOptions({
    queryKey: [...ASSETS_KEY, "versions", assetId],
    queryFn: async ({ signal }) =>
      unwrap(
        await client.api.GET("/assets/{id}/versions", {
          params: { path: { id: assetId } },
          signal,
        }),
      ).items,
    staleTime: 30_000,
  });

/**
 * Die Läufe eines Assets (ADR 0021, `GET /assets/{id}/runs`): die aktiven Sets mit Kandidaten, deren Ziel es ist, der Lauf
 * der aktuellen Version zuerst, sonst neueste zuerst. Liegt unter `ASSETS_KEY`: Eine Entscheidung, die ankommt
 * (`HeldNotices`), ein Upload oder „Als aktuell markieren“ frischen sie mit auf.
 */
export const assetRunsQuery = (assetId: string) =>
  queryOptions({
    queryKey: [...ASSETS_KEY, "runs", assetId],
    queryFn: async ({ signal }) =>
      unwrap(
        await client.api.GET("/assets/{id}/runs", {
          params: { path: { id: assetId } },
          signal,
        }),
      ).items,
  });

/**
 * Eine einzelne Version eines Assets (für den Vergleich, der nur zwei braucht). Der Schlüssel erweitert den der
 * Liste: Wer die Versionen eines Assets auffrischt (Änderungen, Hintergrund-Jobs), macht auch diese ungültig;
 * eine unbekannte Nummer wirft einen `KisteApiError` mit Status 404.
 */
export const versionQuery = (assetId: string, number: number) =>
  queryOptions({
    queryKey: [...versionsQuery(assetId).queryKey, number],
    queryFn: async ({ signal }) =>
      unwrap(
        await client.api.GET("/assets/{id}/versions/{n}", {
          params: { path: { id: assetId, n: number } },
          signal,
        }),
      ),
    // Kommt der Vergleich von der Detailseite, stammt die Version aus deren frischer Liste (siehe `useVersion`): Sie wird
    // nicht gleich noch einmal geholt.
    staleTime: 30_000,
  });

/**
 * Nach den Hintergrund-Jobs einer Version (Metadaten auslesen, Thumbnails erzeugen): alles auffrischen, was
 * ihr Ergebnis zeigt, also Versionen mit ihren Metadaten sowie Liste und Suche mit den Thumbnails. Die
 * Renditions selbst bleiben aus, denn sie liefern gerade den Anlass.
 */
export const refreshAfterJobs = (queryClient: QueryClient) =>
  queryClient.invalidateQueries({
    queryKey: ASSETS_KEY,
    predicate: (query) => query.queryKey[1] !== "renditions",
  });

/** Nachfragen bei laufender Erzeugung der Renditions: Abstand von–bis und wann es aufhört (`renditionPollInterval`). */
export const RENDITION_POLL = { minMs: 2000, maxMs: 30_000, giveUpMs: 15 * 60_000 };

/**
 * Abstand der nächsten Abfrage, wenn die Erzeugung seit `pendingForMs` läuft: ein Viertel davon, mindestens 2 s,
 * höchstens 30 s, nach 15 Minuten keine mehr (Backoff mit Obergrenze). Der Thumbnail-Job hat ein Zeitlimit von
 * 2 Minuten; dauert es länger, warten viele Jobs vor ihm, und dafür genügt seltener Nachfragen. Ein Fokuswechsel fragt
 * trotzdem nach (Standard von TanStack Query).
 */
export function renditionPollInterval(pendingForMs: number): number | false {
  if (pendingForMs >= RENDITION_POLL.giveUpMs) return false;
  return Math.min(Math.max(RENDITION_POLL.minMs, pendingForMs / 4), RENDITION_POLL.maxMs);
}

/** Seit wann (Zeit der Antwort) eine Abfrage der Renditions `pending` meldet; je Eintrag im Cache. */
const pendingSince = new WeakMap<object, number>();

/**
 * Intervall der Abfrage der Renditions: solange `pending`, mit Backoff ab der ersten solchen Antwort, die ein Beobachter
 * sah. Gezählt wird die Zeit, nicht die Abfragen: Auch der Wächter nach Uploads (`createJobWatcher`) fragt denselben
 * Eintrag ab, und wer danach die Seite öffnet, soll nicht schon am Ende angekommen sein.
 */
export const pollForRenditions = (query: {
  state: { data: RenditionList | undefined; dataUpdatedAt: number };
}) => {
  if (query.state.data?.status !== "pending") {
    pendingSince.delete(query);
    return false;
  }
  const since = pendingSince.get(query) ?? query.state.dataUpdatedAt;
  pendingSince.set(query, since);
  return renditionPollInterval(query.state.dataUpdatedAt - since);
};

/**
 * Renditions einer Version und der Stand ihrer Erzeugung; solange Jobs laufen, wird nachgefragt
 * (`pollForRenditions`). Endet die Erzeugung, laden Versionen, Liste und Suche neu: Die Metadaten (Prompt,
 * Auslesewerte) kommen aus demselben Hintergrund-Job-Lauf, aber nicht mit der ersten Antwort.
 */
export const renditionsQuery = (assetId: string, version: number) => {
  const queryKey = [...ASSETS_KEY, "renditions", assetId, version];
  return queryOptions({
    queryKey,
    queryFn: async ({ signal, client: queryClient }) => {
      const list = unwrap(
        await client.api.GET("/assets/{id}/versions/{n}/renditions", {
          params: { path: { id: assetId, n: version } },
          signal,
        }),
      );
      // Vor der Antwort steht im Cache noch der alte Stand; so löst der Übergang genau einmal aus,
      // egal wie viele Stellen dieselbe Abfrage beobachten.
      if (
        queryClient.getQueryData<RenditionList>(queryKey)?.status === "pending" &&
        list.status !== "pending"
      ) {
        void refreshAfterJobs(queryClient);
      }
      return list;
    },
    refetchInterval: pollForRenditions,
  });
};

/**
 * Intervall der Abfragen von Kandidaten: alle 3 s, solange Bild-Kandidaten noch auf ihre Thumbnails warten (sie entstehen
 * per Job nach dem Anlegen), höchstens {@link THUMBNAIL_POLLS} Mal.
 */
export const pollForThumbnails = (query: {
  state: { data: CandidateSetDetail | undefined; dataUpdateCount: number };
}) =>
  query.state.data &&
  query.state.dataUpdateCount < THUMBNAIL_POLLS &&
  awaitsThumbnails(query.state.data.candidates)
    ? 3000
    : false;

/** Kandidaten je Anfrage; das Maximum des Servers. */
const CANDIDATES_PAGE_SIZE = 200;

/**
 * Ein Set mit allen seinen Kandidaten (nach Nummer): Raster und Einzelansicht rechnen mit derselben Liste. Große Sets lädt
 * die Abfrage seitenweise, bis sie vollständig sind. Fehlen Bild-Kandidaten noch die Thumbnails, fragt sie nach
 * (`pollForThumbnails`).
 */
export const candidateSetQuery = (setId: string) =>
  queryOptions({
    queryKey: [...ASSETS_KEY, "candidates", setId],
    queryFn: async ({ signal }): Promise<CandidateSetDetail> => {
      const page = (cursor?: string) =>
        client.api
          .GET("/candidate-sets/{id}", {
            params: { path: { id: setId }, query: { cursor, limit: CANDIDATES_PAGE_SIZE } },
            signal,
          })
          .then(unwrap);
      const first = await page();
      const candidates: Candidate[] = [...first.candidates];
      for (let next = first.nextCursor; next; ) {
        const more = await page(next);
        candidates.push(...more.candidates);
        next = more.nextCursor;
      }
      return { ...first, candidates, nextCursor: undefined };
    },
    refetchInterval: pollForThumbnails,
  });

/**
 * Die Herkunftskette eines Sets hinter seinen direkten Vorgängern (`direct`, ADR 0014): je Stufe weiter zurück eine Anfrage
 * (`GET /candidate-sets/{id}` mit einem Kandidaten, es zählt nur `derivedFrom`), höchstens `ORIGIN_LEVELS` Stufen. Sie liegt
 * unter `ASSETS_KEY`; eine Kette ändert sich nur, wenn sich Sets verschieben oder löschen, 30 s Ruhe genügen.
 */
export const originQuery = (setId: string, direct: readonly Origin[]) =>
  queryOptions({
    queryKey: [...ASSETS_KEY, "origin", setId, direct.map((o) => `${o.assetId}#${o.number}`)],
    queryFn: ({ signal }) =>
      originLevels(
        direct,
        async (assetId) =>
          unwrap(
            await client.api.GET("/candidate-sets/{id}", {
              params: { path: { id: assetId }, query: { limit: 1 } },
              signal,
            }),
          ).derivedFrom,
      ),
    staleTime: 30_000,
    retry: false,
  });

/**
 * Eine Liste des Eingangs (F-115): `me` „Wartet auf dich“, `agents` „Wartet auf Agenten“, seitenweise per Cursor, die
 * jüngste Änderung zuerst; mit `project` (Slug) nur dieses Projekt. Der Server leitet sie aus Status, Entscheidungen über
 * Sets, Threads und Erwähnungen ab: Jede Änderung daran macht sie ungültig, darum liegt sie unter `ASSETS_KEY` (Status,
 * Kommentare, Uploads, Jobs und die Aktionen an Sets frischen sie damit auf, `refreshAfterComment` nennt sie ausdrücklich).
 */
export const inboxQuery = (side: InboxSide, project?: string) =>
  infiniteQueryOptions({
    queryKey: [...ASSETS_KEY, "inbox", "list", side, project ?? null],
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam, signal }) =>
      unwrap(
        await client.api.GET("/inbox", {
          params: { query: { side, project, limit: INBOX_PAGE_SIZE, cursor: pageParam } },
          signal,
        }),
      ),
    getNextPageParam: (last) => last.nextCursor,
  });

/**
 * Die Besetzung eines Projekts (ADR 0025, `GET /projects/{project}/cast`): ohne `state` alle Zustände in der Rangfolge, sonst
 * nur einer, seitenweise per Cursor; jede Seite bringt die Zahlen je Zustand mit (sie folgen `type`, nicht `state`). Liegt
 * unter `ASSETS_KEY`: Status, Kommentare, Uploads und Entscheidungen ändern Zustände, und wer sie ändert, frischt sie mit auf.
 */
export const castQuery = (project: string, filter: { state?: CastState; type?: AssetType }) =>
  infiniteQueryOptions({
    queryKey: [...ASSETS_KEY, "cast", project, filter.state ?? null, filter.type ?? null],
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam, signal }) =>
      unwrap(
        await client.api.GET("/projects/{project}/cast", {
          params: {
            path: { project },
            query: { ...filter, limit: CAST_PAGE_SIZE, cursor: pageParam },
          },
          signal,
        }),
      ),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });

/**
 * Der Verlauf „im Spiel“ eines Assets (`GET /assets/{id}/usage`, ADR 0026): je Zeile Verbraucher, Pfad und Version, offene
 * zuerst. Liegt unter `ASSETS_KEY`: Abmelden eines Verbrauchers schließt Zeilen und frischt ihn damit auf.
 */
export const assetUsageQuery = (assetId: string) =>
  queryOptions({
    queryKey: [...ASSETS_KEY, "usage", assetId],
    queryFn: async ({ signal }) =>
      unwrap(
        await client.api.GET("/assets/{id}/usage", { params: { path: { id: assetId } }, signal }),
      ).items,
  });

/**
 * Die Verbraucher eines Projekts mit offenen Zeilen (`GET /projects/{project}/consumers`, ADR 0026), nach Name; ab
 * Betrachter. Liegt unter `ASSETS_KEY` wie die Besetzung, deren Zustände von denselben Zeilen abhängen.
 */
export const consumersQuery = (project: string) =>
  queryOptions({
    queryKey: [...ASSETS_KEY, "consumers", project],
    queryFn: async ({ signal }) =>
      unwrap(
        await client.api.GET("/projects/{project}/consumers", {
          params: { path: { project } },
          signal,
        }),
      ).items,
  });

/** Alle neuen Einträge eines Projekts, Seite für Seite mit der größten Seite (`CAST_MAX_PAGE_SIZE`), und die erste Seite. */
async function allNew(project: string, signal: AbortSignal) {
  const page = (cursor?: string) =>
    client.api
      .GET("/projects/{project}/cast", {
        params: { path: { project }, query: { state: "new", limit: CAST_MAX_PAGE_SIZE, cursor } },
        signal,
      })
      .then(unwrap);
  const first = await page();
  const items = [...first.items];
  for (let next = first.nextCursor; next; ) {
    const more = await page(next);
    items.push(...more.items);
    next = more.nextCursor;
  }
  return { first, items };
}

/**
 * Der Abzug des Durchgangs (ADR 0025, Abschnitt 4): alle neuen Einträge eines Projekts, aller Typen (Reihenfolge des
 * Servers), dazu `asOf` und `syncedAt` der ersten Seite. Den Filter nach Typ wendet der Durchgang selbst an: „Rest als
 * gesehen markieren“ gilt für das ganze Projekt und nennt die Zahl aller Einträge des Abzugs ohne Urteil (ADR 0025,
 * Nachtrag). Liegt bewusst nicht unter `ASSETS_KEY` und veraltet nie: Urteile nehmen Einträge aus „Neu“, der Durchgang soll
 * aber bei Reihenfolge und „3 von 8“ bleiben. `opened` unterscheidet die Abzüge: Jedes Öffnen (Neuladen) nimmt einen neuen.
 */
export const passSnapshotQuery = (project: string, opened: number) =>
  queryOptions({
    queryKey: ["pass", project, opened],
    queryFn: async ({ signal }) => {
      const { first, items } = await allNew(project, signal);
      return { items, asOf: first.asOf, syncedAt: first.syncedAt };
    },
    staleTime: Number.POSITIVE_INFINITY,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });

/**
 * Wie viele Assets des Projekts seit dem Abzug des Durchgangs (`asOf`) neu sind: Sie bleiben nach „Rest als gesehen
 * markieren“ neu (ADR 0025, Nachtrag). Unter `ASSETS_KEY`: Nach jedem Urteil lädt es neu.
 */
export const passSinceQuery = (project: string, asOf: string) =>
  queryOptions({
    queryKey: [...ASSETS_KEY, "cast", project, "since", asOf],
    queryFn: async ({ signal }) => {
      const { items } = await allNew(project, signal);
      return items.filter((entry) => entry.changedAt > asOf).length;
    },
  });

/**
 * Nur die Zahlen und der Abgleich der Besetzung (ein Eintrag): Ohne `?state=` wählt die Seite damit den ersten nicht leeren
 * Zustand, ehe sie dessen Einträge lädt.
 */
export const castCountsQuery = (project: string, type: AssetType | undefined) =>
  queryOptions({
    queryKey: [...ASSETS_KEY, "cast", project, "counts", type ?? null],
    queryFn: async ({ signal }) =>
      unwrap(
        await client.api.GET("/projects/{project}/cast", {
          params: { path: { project }, query: { type, limit: 1 } },
          signal,
        }),
      ),
  });

/** Wie oft der Eingang von selbst nachfragt, solange die Seite sichtbar ist (ms). */
const INBOX_POLL_MS = 60_000;

/**
 * Die Besetzungszahlen je Projekt (ADR 0025 und 0029, `GET /cast/counts`): `counts` je Zustand und `syncedAt` für alle
 * sichtbaren aktiven Projekte in einer Abfrage. Die Seitenleiste, die Schaltfläche „Alles gesehen“ und der Leerzustand des
 * Eingangs lesen daraus `counts.new` (über `useProjectNew`); der Start braucht alle Zustände. Liegt unter `ASSETS_KEY`:
 * Urteile, Uploads und „Alles gesehen“ ändern die Zahlen, und wer sie ändert, frischt sie mit auf.
 */
export const castSidebarQuery = queryOptions({
  queryKey: [...ASSETS_KEY, "cast", "sidebar"],
  queryFn: async ({ signal }) => unwrap(await client.api.GET("/cast/counts", { signal })).items,
  refetchInterval: INBOX_POLL_MS,
});

/**
 * So viele Einträge haben die beiden Listen des Eingangs (Seitenleiste, Reiter); ohne Beschränkung auf ein Projekt. Sie
 * fragen jede Minute nach, solange die Seite sichtbar ist (und beim Fokus): Haben sich die Zähler geändert (ein Agent hat
 * geliefert, jemand hat woanders entschieden), sind auch die Listen veraltet und laden neu.
 */
export const inboxCountsQuery = queryOptions({
  queryKey: [...ASSETS_KEY, "inbox", "counts"],
  queryFn: async ({ signal, client: queryClient }) => {
    const counts = unwrap(await client.api.GET("/inbox/counts", { signal }));
    const before = queryClient.getQueryData<InboxCounts>([...ASSETS_KEY, "inbox", "counts"]);
    const lists = { queryKey: [...ASSETS_KEY, "inbox", "list"] };
    // Lädt eine Liste schon (die eigene Änderung hat alles ungültig gemacht), wäre das ein zweiter Abruf für denselben Stand.
    if (
      before &&
      (before.me !== counts.me || before.agents !== counts.agents) &&
      queryClient.isFetching(lists) === 0
    ) {
      void queryClient.invalidateQueries(lists);
    }
    return counts;
  },
  refetchInterval: INBOX_POLL_MS,
});

/** Wurzel der Kommentar-Queries (je Asset eine Liste); wer Kommentare ändert, macht damit alle ungültig. */
export const COMMENTS_KEY = ["comments"] as const;

/**
 * Alle Kommentare eines Assets über alle Versionen, älteste zuerst; Antworten verweisen per `parentId` auf ihren
 * Wurzelkommentar. Nach Version und Zustand filtert die Oberfläche selbst, so kostet ein Wechsel keine Anfrage. Die
 * Liste kommt seitenweise; die Abfrage holt alle Seiten, bis `nextCursor` fehlt (eine Seite kann einen Thread teilen).
 */
export const commentsQuery = (assetId: string) =>
  queryOptions({
    queryKey: [...COMMENTS_KEY, assetId],
    queryFn: async ({ signal }) => {
      const comments: Comment[] = [];
      let cursor: string | undefined;
      do {
        const page = unwrap(
          await client.api.GET("/assets/{id}/comments", {
            params: { path: { id: assetId }, query: { cursor, limit: COMMENTS_MAX_PAGE_SIZE } },
            signal,
          }),
        );
        comments.push(...page.items);
        cursor = page.nextCursor;
      } while (cursor);
      return comments;
    },
  });

/**
 * Nach einer Änderung an Kommentaren: Kommentarlisten und alles auffrischen, was ihre Folgen zeigt, also das Asset
 * (Zähler `openComments`, Aktivität), Liste und Suche, den Eingang (ein offener Thread legt den Ball zum Agenten) und die
 * Besetzung (ein offener Wurzelthread eines Menschen macht die Version zu einer beurteilten, ADR 0025). Versionen und
 * Renditions bleiben unberührt.
 */
export const refreshAfterComment = (queryClient: QueryClient) =>
  Promise.all([
    queryClient.invalidateQueries({ queryKey: COMMENTS_KEY }),
    queryClient.invalidateQueries({
      queryKey: ASSETS_KEY,
      predicate: (query) =>
        ["detail", "search", "inbox", "cast"].includes(String(query.queryKey[1])),
    }),
  ]);

/** Wurzel der Status-Queries (je Asset ein Verlauf); wer einen Status ändert, macht damit alle ungültig. */
export const STATUS_KEY = ["status-changes"] as const;

/**
 * Alle Statuswechsel eines Assets über alle Versionen, älteste zuerst. Versions-Panel (Verlauf) und Kommentar-Zeitleiste
 * (Wechsel mit Begründung) filtern selbst, so teilen sie sich eine Anfrage.
 */
export const statusChangesQuery = (assetId: string) =>
  queryOptions({
    queryKey: [...STATUS_KEY, assetId],
    queryFn: async ({ signal }) =>
      unwrap(
        await client.api.GET("/assets/{id}/status-history", {
          params: { path: { id: assetId } },
          signal,
        }),
      ).items,
  });

/**
 * Nach einer Statusänderung: Verlauf und alles auffrischen, was den Status zeigt, also Versionen, Asset sowie Liste und
 * Suche (Aktivität, Status-Filter). Die Renditions bleiben unberührt.
 */
export const refreshAfterStatus = (queryClient: QueryClient) =>
  Promise.all([
    queryClient.invalidateQueries({ queryKey: STATUS_KEY }),
    queryClient.invalidateQueries({
      queryKey: ASSETS_KEY,
      predicate: (query) => query.queryKey[1] !== "renditions",
    }),
  ]);

/** Wurzel der Benutzer-Vorschläge. */
export const USERS_KEY = ["users"] as const;

/** Treffer pro Anfrage der @-Vervollständigung. */
const USER_SUGGESTIONS = 8;

/**
 * Menschen und Agenten, deren Handle oder Name mit `prefix` beginnt, nach Handle sortiert (@-Vervollständigung). Mit
 * `project` (Slug oder ID) nur Mitglieder dieses Projekts und Agenten (ADR 0016): Wer das Asset nicht sieht, wäre
 * vergeblich erwähnt. Das Projekt steht im Schlüssel, damit zwei Projekte nicht dieselbe Liste teilen.
 */
export const userSuggestionsQuery = (prefix: string, project?: string) =>
  queryOptions({
    queryKey: [...USERS_KEY, project ?? "", prefix],
    queryFn: async ({ signal }) =>
      unwrap(
        await client.api.GET("/users", {
          params: { query: { prefix: prefix || undefined, project, limit: USER_SUGGESTIONS } },
          signal,
        }),
      ).items,
    staleTime: 60_000,
  });

/** Wurzel der Tag-Vorschläge; wer Tags ändert, macht sie damit ungültig (die Häufigkeiten ändern sich). */
export const TAGS_KEY = ["tags"] as const;

/** Tag-Vorschläge zu einem Anfang, häufigste zuerst. */
export const tagSuggestionsQuery = (prefix: string) =>
  queryOptions({
    queryKey: [...TAGS_KEY, prefix],
    queryFn: async ({ signal }) =>
      unwrap(
        await client.api.GET("/tags", {
          params: { query: { prefix: prefix || undefined, limit: 20 } },
          signal,
        }),
      ).items,
    staleTime: 60_000,
  });

/**
 * Wurzel der Gast-Link-Queries, unter `ASSETS_KEY`: Archivieren, Verschieben und Rollen ändern den Zustand der Links
 * (`suspended`), und wer Assets ändert, frischt sie damit mit auf. Anlegen und Widerrufen machen sie ungültig.
 */
export const GUEST_LINKS_KEY = [...ASSETS_KEY, "guest-links"] as const;

/**
 * Gast-Links eines Assets (`GET /assets/{id}/share-links`, ab Bearbeiter), neueste zuerst, auch abgelaufene und
 * widerrufene. Das Token steht nie darin: Es gibt es nur einmal, in der Antwort auf das Anlegen (siehe `GuestLinkDialog`).
 */
export const guestLinksQuery = (assetId: string) =>
  queryOptions({
    queryKey: [...GUEST_LINKS_KEY, assetId],
    queryFn: async ({ signal }) =>
      unwrap(
        await client.api.GET("/assets/{id}/share-links", {
          params: { path: { id: assetId } },
          signal,
        }),
      ).items,
  });

/** Wurzel der Token-Queries (eigene und die der Agenten); wer Tokens anlegt oder widerruft, macht damit alle ungültig. */
export const TOKENS_KEY = ["tokens"] as const;

/**
 * Eigene API-Tokens, neueste zuerst, auch widerrufene und abgelaufene. Das Klartext-Token enthält die Liste nie: Es steht
 * nur in der Antwort auf das Anlegen und nirgends im Cache (siehe `TokenDialog`).
 */
export const tokensQuery = queryOptions({
  queryKey: [...TOKENS_KEY, "own"],
  queryFn: async ({ signal }) => unwrap(await client.api.GET("/tokens", { signal })).items,
});

/** Wurzel der Agenten-Queries; wer Agenten anlegt, umbenennt oder deaktiviert, macht damit die Liste ungültig. */
export const AGENTS_KEY = ["agents"] as const;

/** Alle Agenten, auch deaktivierte, nach Handle; nur für Admins (sonst 403 `admin_required`). */
export const agentsQuery = queryOptions({
  queryKey: [...AGENTS_KEY, "list"],
  queryFn: async ({ signal }) => unwrap(await client.api.GET("/agents", { signal })).items,
});

/**
 * Die Agenten für die Seitenleiste, nach Handle, ohne deaktivierte. Jede angemeldete Person darf sie sehen (anders als
 * `agentsQuery`, nur für Admins). Liegt unter `AGENTS_KEY`: Wer Agenten anlegt, umbenennt oder deaktiviert, frischt sie auf.
 * ponytail: `GET /users` kennt keinen Filter nach Art; die Abfrage holt die ersten 100 Benutzer (das Maximum) und behält die
 * Agenten. Gibt es einmal mehr als 100 Menschen und Agenten, braucht der Server einen Filter `kind`.
 */
export const agentNavQuery = queryOptions({
  queryKey: [...AGENTS_KEY, "nav"],
  queryFn: async ({ signal }) =>
    unwrap(
      await client.api.GET("/users", { params: { query: { limit: 100 } }, signal }),
    ).items.filter((user) => user.kind === "agent"),
  staleTime: 60_000,
});

/** Wurzel der Konto-Queries; wer ein Konto deaktiviert, aktiviert oder sein Admin-Recht ändert, macht damit die Liste ungültig. */
export const ACCOUNTS_KEY = ["accounts"] as const;

/** Alle Menschen, auch deaktivierte, nach Handle; keine Agenten. Nur für Admins (sonst 403 `admin_required`). */
export const accountsQuery = queryOptions({
  queryKey: [...ACCOUNTS_KEY, "list"],
  queryFn: async ({ signal }) => unwrap(await client.api.GET("/accounts", { signal })).items,
});

/** Wurzel der Abfragen des Audit-Logs. */
export const AUDIT_KEY = ["audit"] as const;

/** Einträge je Seite des Audit-Logs (der Server erlaubt bis 200). */
export const AUDIT_PAGE_SIZE = 50;

/**
 * Das Audit-Log mit diesen Filtern, neueste zuerst, seitenweise per Cursor. Nur für Admins (sonst 403 `admin_required`).
 * `from` rechnet der Aufrufer aus dem Zeitraum einmal je Filteränderung aus: Er steht im Abfrageschlüssel, und ein bei jedem
 * Rendern neuer Zeitpunkt hieße bei jedem Rendern eine neue Abfrage.
 */
export const auditQuery = (search: AuditSearch, from: string | undefined) => {
  const params = auditParams(search, from);
  return infiniteQueryOptions({
    queryKey: [...AUDIT_KEY, "list", params],
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam, signal }) =>
      unwrap(
        await client.api.GET("/audit", {
          params: { query: { ...params, limit: AUDIT_PAGE_SIZE, cursor: pageParam } },
          signal,
        }),
      ),
    getNextPageParam: (last) => last.nextCursor,
    // Ein Neuladen holt alle bisherigen Seiten nacheinander; nicht bei jedem Fokus.
    refetchOnWindowFocus: false,
  });
};

export const INVITATIONS_KEY = ["invitations"] as const;

/**
 * Einladungen, neueste zuerst, mit Status, Konto und Mitgliedschaften; nie mit Token oder Link (der steht nur in der
 * Antwort des Ausstellens). Nur für Admins (sonst 403 `admin_required`).
 */
export const invitationsQuery = queryOptions({
  queryKey: [...INVITATIONS_KEY, "list"],
  queryFn: async ({ signal }) => unwrap(await client.api.GET("/invitations", { signal })).items,
});

/** Tokens eines Agenten, neueste zuerst; liegt unter `TOKENS_KEY`, damit Anlegen und Widerrufen sie mit auffrischen. */
export const agentTokensQuery = (agentId: string) =>
  queryOptions({
    queryKey: [...TOKENS_KEY, "agent", agentId],
    queryFn: async ({ signal }) =>
      unwrap(
        await client.api.GET("/agents/{id}/tokens", { params: { path: { id: agentId } }, signal }),
      ).items,
  });

/** Adresse einer gespeicherten Datei (Blob), z. B. eines Thumbnails; das Session-Cookie geht mit. */
export const blobUrl = (sha256: string) => `/api/v1/blobs/${sha256}`;

/** Adresse einer Datei der Version `version`; `path` darf `/` enthalten (z. B. `textures/hull.png`). */
export const fileUrl = (assetId: string, version: number, path: string) =>
  `/api/v1/assets/${encodeURIComponent(assetId)}/versions/${version}/files/${path
    .split("/")
    .map(encodeURIComponent)
    .join("/")}`;

/**
 * Wurzel der Mitglieder-Queries (Listen und Kandidaten); wer Mitglieder hinzufügt, ihre Rolle ändert oder sie entfernt,
 * macht damit alle ungültig.
 */
export const MEMBERS_KEY = ["members"] as const;

/** Mitglieder eines Projekts (Slug oder ID), auch deaktivierte; nur ab Projekt-Admin (sonst 403 `insufficient_role`). */
export const membersQuery = (project: string) =>
  queryOptions({
    queryKey: [...MEMBERS_KEY, "list", project],
    queryFn: async ({ signal }) =>
      unwrap(
        await client.api.GET("/projects/{project}/members", {
          params: { path: { project } },
          signal,
        }),
      ).items,
  });

/**
 * Die Benutzer, unter denen „Mitglied hinzufügen“ wählt: alle, die die angemeldete Person sieht (globale Admins jeden
 * aktiven Menschen, Projekt-Admins die Mitglieder ihrer anderen Projekte, #184); Agenten und Mitglieder filtert die Seite.
 * ponytail: `GET /users` liefert höchstens 100 und kennt keinen Filter nach Art; mit mehr Menschen und Agenten fehlen
 * welche in der Auswahl. Dann braucht der Server einen Filter `kind` (wie bei `agentNavQuery`) oder die Auswahl eine Suche.
 */
export const memberCandidatesQuery = queryOptions({
  queryKey: [...MEMBERS_KEY, "candidates"],
  queryFn: async ({ signal }) =>
    unwrap(await client.api.GET("/users", { params: { query: { limit: 100 } }, signal })).items,
});
