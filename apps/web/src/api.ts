import {
  type AssetType,
  CAST_MAX_PAGE_SIZE,
  CAST_PAGE_SIZE,
  type CastState,
  COMMENTS_MAX_PAGE_SIZE,
  INBOX_PAGE_SIZE,
  type InboxSide,
} from "@kiste/core";
import {
  type Candidate,
  type CandidateSetDetail,
  type Comment,
  createKisteClient,
  type RenditionList,
  unwrap,
  type Version,
} from "@quirkfish/kiste-api";
import { infiniteQueryOptions, type QueryClient, queryOptions } from "@tanstack/react-query";
import { type AssetSearch, searchParams } from "@/lib/asset-search";
import { type AuditSearch, auditParams } from "@/lib/audit";
import { awaitsThumbnails, THUMBNAIL_POLLS } from "@/lib/candidates";
import type { InboxCounts } from "@/lib/inbox";
import { type Origin, originLevels } from "@/lib/origin";

/**
 * Client for the API of the same server. The session cookie is sent automatically (fetch sends cookies for the
 * same origin); mutating requests carry the `Origin` header, which the server checks (CSRF).
 */
export const client = createKisteClient({ baseUrl: window.location.origin });

/** Signed-in user or `null`. The web UI signs in with a session, so there is always a user there. */
export const meQuery = queryOptions({
  queryKey: ["me"],
  queryFn: async () => {
    const result = await client.api.GET("/auth/me");
    return result.response.status === 401 ? null : unwrap(result).user;
  },
  staleTime: Number.POSITIVE_INFINITY,
});

/** Only paths of this app as a redirect target, no foreign addresses (`//evil.example`). */
export function safeRedirect(target: string | undefined): string {
  return target && /^\/(?![/\\])/.test(target) ? target : "/";
}

/** Root of the project queries; whoever changes projects invalidates all of them with it. */
export const PROJECTS_KEY = ["projects"] as const;

/**
 * All projects including archived ones. Sidebar and overview filter themselves, so both share one cache entry and
 * a change updates both.
 */
export const projectsQuery = queryOptions({
  queryKey: [...PROJECTS_KEY, "list"],
  queryFn: async () =>
    unwrap(await client.api.GET("/projects", { params: { query: { archive: "all" } } })).items,
});

/** A project by slug; an unknown project throws a `KisteApiError` with status 404. */
export const projectQuery = (slug: string) =>
  queryOptions({
    queryKey: [...PROJECTS_KEY, "detail", slug],
    queryFn: async () =>
      unwrap(await client.api.GET("/projects/{project}", { params: { path: { project: slug } } })),
  });

/** Root of the asset queries (search and lists); whoever changes assets invalidates all of them with it. */
export const ASSETS_KEY = ["assets"] as const;

/** Hits per request: divisible by 2, 3, 4 and 6, so the last row of the grid is full. */
const SEARCH_PAGE_SIZE = 48;

/**
 * Assets by search term and filters, page by page via cursor. Changing the filters replaces the query with its pages.
 */
export const assetSearchQuery = (search: AssetSearch) => {
  const params = searchParams(search);
  return infiniteQueryOptions({
    queryKey: [...ASSETS_KEY, "search", params],
    initialPageParam: undefined as string | undefined,
    // Every page says how it is sorted: as a placeholder for the next search it outlives the parameters it came from.
    queryFn: async ({ pageParam, signal }) => ({
      ...unwrap(
        await client.api.GET("/search", {
          params: { query: { ...params, limit: SEARCH_PAGE_SIZE, cursor: pageParam } },
          signal,
        }),
      ),
      sort: params.sort,
    }),
    getNextPageParam: (last) => last.nextCursor,
    // A refetch loads all pages so far one after another; with many pages, not on every focus.
    staleTime: 30_000,
    refetchOnWindowFocus: false,
  });
};

/**
 * An asset by address (`project-slug/asset-slug`); an unknown one throws a `KisteApiError` with status 404. Lives
 * under `ASSETS_KEY`, so every change to assets refreshes it as well.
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
 * All versions of an asset with files, metadata and provenance, oldest first. Valid for 30 s like the single
 * version: returning to the detail page shows the list at once; changes invalidate it (`ASSETS_KEY`).
 */
export const versionsQuery = (assetId: string) =>
  queryOptions({
    queryKey: [...ASSETS_KEY, "versions", assetId],
    // The route pages (at most 200 per page); the tab shows all versions, so it follows `nextCursor` to the end.
    queryFn: async ({ signal }) => {
      const items: Version[] = [];
      let cursor: string | undefined;
      do {
        const page = unwrap(
          await client.api.GET("/assets/{id}/versions", {
            params: { path: { id: assetId }, query: { limit: 200, cursor } },
            signal,
          }),
        );
        items.push(...page.items);
        cursor = page.nextCursor;
      } while (cursor);
      return items;
    },
    staleTime: 30_000,
  });

/**
 * The runs of an asset (ADR 0021, `GET /assets/{id}/runs`): the active sets with candidates that target it, the run
 * of the current version first, otherwise newest first. Lives under `ASSETS_KEY`: an incoming decision
 * (`HeldNotices`), an upload or "Mark as current" refresh it as well.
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
 * A single version of an asset (for the comparison, which needs only two). The key extends that of the list:
 * whoever refreshes the versions of an asset (changes, background jobs) invalidates this one too; an unknown
 * number throws a `KisteApiError` with status 404.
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
    // When the comparison comes from the detail page, the version is taken from its fresh list (see `useVersion`): it
    // is not fetched again right away.
    staleTime: 30_000,
  });

/**
 * After the background jobs of a version (reading metadata, generating thumbnails): refresh everything that shows
 * their result, i.e. versions with their metadata and list and search with the thumbnails. The renditions
 * themselves are left out, because they are what triggered this.
 */
export const refreshAfterJobs = (queryClient: QueryClient) =>
  queryClient.invalidateQueries({
    queryKey: ASSETS_KEY,
    predicate: (query) => query.queryKey[1] !== "renditions",
  });

/** Polling while renditions are being generated: interval from–to and when it stops (`renditionPollInterval`). */
export const RENDITION_POLL = { minMs: 2000, maxMs: 30_000, giveUpMs: 15 * 60_000 };

/**
 * Interval of the next query when generation has been running for `pendingForMs`: a quarter of that, at least 2 s,
 * at most 30 s, none after 15 minutes (capped backoff). The thumbnail job has a 2-minute time limit; if it takes
 * longer, many jobs are queued ahead of it, and polling less often is enough for that. A focus change still
 * refetches (TanStack Query default).
 */
export function renditionPollInterval(pendingForMs: number): number | false {
  if (pendingForMs >= RENDITION_POLL.giveUpMs) return false;
  return Math.min(Math.max(RENDITION_POLL.minMs, pendingForMs / 4), RENDITION_POLL.maxMs);
}

/** Since when (time of the response) a renditions query reports `pending`; per cache entry. */
const pendingSince = new WeakMap<object, number>();

/**
 * Polling interval of the renditions query: while `pending`, with backoff from the first such response an observer
 * saw. Time is counted, not queries: the watcher after uploads (`createJobWatcher`) queries the same entry too, and
 * whoever opens the page afterwards should not already have reached the end.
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
 * Renditions of a version and the state of their generation; polls while jobs are running
 * (`pollForRenditions`). When generation ends, versions, list and search reload: the metadata (prompt, extracted
 * values) come from the same background job run, but not with the first response.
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
      // Before the response, the cache still holds the old state; this way the transition fires exactly once,
      // no matter how many places observe the same query.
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
 * Polling interval of candidate queries: every 3 s while image candidates are still waiting for their thumbnails
 * (a job creates them after the set is created), at most {@link THUMBNAIL_POLLS} times.
 */
export const pollForThumbnails = (query: {
  state: { data: CandidateSetDetail | undefined; dataUpdateCount: number };
}) =>
  query.state.data &&
  query.state.dataUpdateCount < THUMBNAIL_POLLS &&
  awaitsThumbnails(query.state.data.candidates)
    ? 3000
    : false;

/** Candidates per request; the server's maximum. */
const CANDIDATES_PAGE_SIZE = 200;

/**
 * A set with all its candidates (by number): grid and single view work with the same list. Large sets are loaded
 * page by page until complete. If image candidates still lack thumbnails, the query polls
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
 * The provenance chain of a set beyond its direct predecessors (`direct`, ADR 0014): one request per level further
 * back (`GET /candidate-sets/{id}` with one candidate, only `derivedFrom` counts), at most `ORIGIN_LEVELS` levels.
 * Lives under `ASSETS_KEY`; a chain only changes when sets are moved or deleted, so 30 s of staleness is enough.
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
 * A list from `GET /inbox` (F-115), on the start page `me` "Questions for you" and `agents` "With agents", page by
 * page via cursor, most recent change first; with `project` (slug) only that project. The server derives it from
 * status, decisions on sets, threads and mentions: every change to those invalidates it, which is why it lives under
 * `ASSETS_KEY` (status, comments, uploads, jobs and the actions on sets refresh it that way; `refreshAfterComment`
 * names it explicitly).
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
 * The cast of a project (ADR 0025, `GET /projects/{project}/cast`): without `state` all states in ranking order,
 * otherwise only one, page by page via cursor; every page brings the counts per state (they follow `type`, not
 * `state`). Lives under `ASSETS_KEY`: status, comments, uploads and decisions change states, and whoever changes
 * them refreshes it as well.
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
 * The "in game" history of an asset (`GET /assets/{id}/usage`, ADR 0026): per row consumer, path and version, open
 * rows first. Lives under `ASSETS_KEY`: deregistering a consumer closes rows and so refreshes it.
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
 * The consumers of a project with open rows (`GET /projects/{project}/consumers`, ADR 0026), by name; from viewer
 * up. Lives under `ASSETS_KEY` like the cast, whose states depend on the same rows.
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

/** All new entries of a project, page by page with the largest page size (`CAST_MAX_PAGE_SIZE`), and the first page. */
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
 * The snapshot of the pass (ADR 0025, section 4): all new entries of a project, of all types (server order), plus
 * `asOf` and `syncedAt` of the first page. The pass applies the type filter itself: "Mark rest as seen" applies to
 * the whole project and names the number of all entries of the snapshot without a verdict (ADR 0025, addendum).
 * Deliberately not under `ASSETS_KEY` and never stale: verdicts take entries out of "New", but the pass should keep
 * its order and "3 of 8". `opened` distinguishes the snapshots: every opening (reload) takes a new one.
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
 * How many assets of the project are new since the snapshot of the pass (`asOf`): they stay new after "Mark rest as
 * seen" (ADR 0025, addendum). Under `ASSETS_KEY`: it reloads after every verdict.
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
 * Only the counts and the sync state of the cast (one entry): without `?state=`, the page uses them to pick the
 * first non-empty state before loading its entries.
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

/** How often counters and cast counts poll on their own while the page is visible (ms). */
const INBOX_POLL_MS = 60_000;

/**
 * The cast counts per project (ADR 0025 and 0029, `GET /cast/counts`): `counts` per state and `syncedAt` for all
 * visible active projects in one query. The sidebar and the "All seen" button read `counts.new` from it (via
 * `useProjectNew`); the start page needs all states. Lives under `ASSETS_KEY`: verdicts, uploads and "All seen"
 * change the counts, and whoever changes them refreshes it as well.
 */
export const castSidebarQuery = queryOptions({
  queryKey: [...ASSETS_KEY, "cast", "sidebar"],
  queryFn: async ({ signal }) => unwrap(await client.api.GET("/cast/counts", { signal })).items,
  refetchInterval: INBOX_POLL_MS,
});

/**
 * How many entries the two lists of `GET /inbox` have (sidebar counter "Start n", list titles on the start page);
 * not limited to one project. They poll every minute while the page is visible (and on focus): if the counters
 * changed (an agent delivered, someone decided elsewhere), the lists are stale too and reload.
 */
export const inboxCountsQuery = queryOptions({
  queryKey: [...ASSETS_KEY, "inbox", "counts"],
  queryFn: async ({ signal, client: queryClient }) => {
    const counts = unwrap(await client.api.GET("/inbox/counts", { signal }));
    const before = queryClient.getQueryData<InboxCounts>([...ASSETS_KEY, "inbox", "counts"]);
    const lists = { queryKey: [...ASSETS_KEY, "inbox", "list"] };
    // If a list is already loading (the own change invalidated everything), this would be a second fetch for the same state.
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

/** Root of the comment queries (one list per asset); whoever changes comments invalidates all of them with it. */
export const COMMENTS_KEY = ["comments"] as const;

/**
 * All comments of an asset across all versions, oldest first; replies point to their root comment via `parentId`.
 * The UI filters by version and state itself, so switching costs no request. The list comes page by page; the
 * query fetches all pages until `nextCursor` is missing (a page can split a thread).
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
 * After a change to comments: refresh comment lists and everything that shows their consequences, i.e. the asset
 * (`openComments` counter, activity), list and search, the start page lists (an open thread passes the ball to the
 * agent) and the cast (an open root thread by a human makes the version a judged one, ADR 0025). Versions and
 * renditions stay untouched.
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

/** Root of the status queries (one history per asset); whoever changes a status invalidates all of them with it. */
export const STATUS_KEY = ["status-changes"] as const;

/**
 * All status changes of an asset across all versions, oldest first. Version panel (history) and comment timeline
 * (changes with a reason) filter themselves, so they share one request.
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
 * After a status change: refresh the history and everything that shows the status, i.e. versions, asset, list and
 * search (activity, status filter). The renditions stay untouched.
 */
export const refreshAfterStatus = (queryClient: QueryClient) =>
  Promise.all([
    queryClient.invalidateQueries({ queryKey: STATUS_KEY }),
    queryClient.invalidateQueries({
      queryKey: ASSETS_KEY,
      predicate: (query) => query.queryKey[1] !== "renditions",
    }),
  ]);

/** Root of the user suggestions. */
export const USERS_KEY = ["users"] as const;

/** Hits per request of the @ completion. */
const USER_SUGGESTIONS = 8;

/**
 * Humans and agents whose handle or name starts with `prefix`, sorted by handle (@ completion). With `project`
 * (slug or ID) only members of that project and agents (ADR 0016): mentioning someone who cannot see the asset would
 * be pointless. The project is part of the key so two projects do not share the same list.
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

/** Root of the tag suggestions; whoever changes tags invalidates them with it (the frequencies change). */
export const TAGS_KEY = ["tags"] as const;

/** Tag suggestions for a prefix, most frequent first. */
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
 * Root of the guest link queries, under `ASSETS_KEY`: archiving, moving and changing roles change the state of the
 * links (`suspended`), and whoever changes assets refreshes them that way. Creating and revoking invalidate them.
 */
export const GUEST_LINKS_KEY = [...ASSETS_KEY, "guest-links"] as const;

/**
 * Guest links of an asset (`GET /assets/{id}/share-links`, from editor up), newest first, including expired and
 * revoked ones. The token is never in it: it exists only once, in the response to creating the link (see
 * `GuestLinkDialog`).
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

/** Root of the token queries (own and agents'); whoever creates or revokes tokens invalidates all of them with it. */
export const TOKENS_KEY = ["tokens"] as const;

/**
 * Own API tokens, newest first, including revoked and expired ones. The list never contains the plain-text token: it
 * is only in the response to creating it and nowhere in the cache (see `TokenDialog`).
 */
export const tokensQuery = queryOptions({
  queryKey: [...TOKENS_KEY, "own"],
  queryFn: async ({ signal }) => unwrap(await client.api.GET("/tokens", { signal })).items,
});

/** Root of the agent queries; whoever creates, renames or deactivates agents invalidates the list with it. */
export const AGENTS_KEY = ["agents"] as const;

/** All agents, including deactivated ones, by handle; admins only (otherwise 403 `admin_required`). */
export const agentsQuery = queryOptions({
  queryKey: [...AGENTS_KEY, "list"],
  queryFn: async ({ signal }) => unwrap(await client.api.GET("/agents", { signal })).items,
});

/** Root of the account queries; whoever deactivates or activates an account or changes its admin right invalidates the list with it. */
export const ACCOUNTS_KEY = ["accounts"] as const;

/** All humans, including deactivated ones, by handle; no agents. Admins only (otherwise 403 `admin_required`). */
export const accountsQuery = queryOptions({
  queryKey: [...ACCOUNTS_KEY, "list"],
  queryFn: async ({ signal }) => unwrap(await client.api.GET("/accounts", { signal })).items,
});

/** Root of the audit log queries. */
export const AUDIT_KEY = ["audit"] as const;

/** Entries per page of the audit log (the server allows up to 200). */
export const AUDIT_PAGE_SIZE = 50;

/**
 * The audit log with these filters, newest first, page by page via cursor. Admins only (otherwise 403
 * `admin_required`). The caller computes `from` from the time range once per filter change: it is part of the query
 * key, and a new point in time on every render would mean a new query on every render.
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
    // A refetch loads all pages so far one after another; not on every focus.
    refetchOnWindowFocus: false,
  });
};

export const INVITATIONS_KEY = ["invitations"] as const;

/**
 * Invitations, newest first, with status, account and memberships; never with token or link (those are only in the
 * response to issuing one). Admins only (otherwise 403 `admin_required`).
 */
export const invitationsQuery = queryOptions({
  queryKey: [...INVITATIONS_KEY, "list"],
  queryFn: async ({ signal }) => unwrap(await client.api.GET("/invitations", { signal })).items,
});

/** Tokens of an agent, newest first; lives under `TOKENS_KEY` so creating and revoking refresh them as well. */
export const agentTokensQuery = (agentId: string) =>
  queryOptions({
    queryKey: [...TOKENS_KEY, "agent", agentId],
    queryFn: async ({ signal }) =>
      unwrap(
        await client.api.GET("/agents/{id}/tokens", { params: { path: { id: agentId } }, signal }),
      ).items,
  });

/** Address of a stored file (blob), e.g. a thumbnail; the session cookie is sent along. */
export const blobUrl = (sha256: string) => `/api/v1/blobs/${sha256}`;

/** Address of a file of version `version`; `path` may contain `/` (e.g. `textures/hull.png`). */
export const fileUrl = (assetId: string, version: number, path: string) =>
  `/api/v1/assets/${encodeURIComponent(assetId)}/versions/${version}/files/${path
    .split("/")
    .map(encodeURIComponent)
    .join("/")}`;

/**
 * Root of the member queries (lists and candidates); whoever adds members, changes their role or removes them
 * invalidates all of them with it.
 */
export const MEMBERS_KEY = ["members"] as const;

/** Members of a project (slug or ID), including deactivated ones; project admin and up only (otherwise 403 `insufficient_role`). */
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
 * The users "Add member" chooses from: everyone the signed-in person sees (global admins every active human, project
 * admins the members of their other projects); the page filters out agents and existing members.
 * ponytail: `GET /users` returns at most 100 and has no filter by kind; with more humans and agents, some are missing
 * from the choice. Then the server needs a `kind` filter or the choice needs a search.
 */
export const memberCandidatesQuery = queryOptions({
  queryKey: [...MEMBERS_KEY, "candidates"],
  queryFn: async ({ signal }) =>
    unwrap(await client.api.GET("/users", { params: { query: { limit: 100 } }, signal })).items,
});
