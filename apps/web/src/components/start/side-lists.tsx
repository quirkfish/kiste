import type { InboxSide } from "@kiste/core";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { BotIcon, CheckIcon } from "lucide-react";
import { type ReactNode, useId, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { inboxCountsQuery, inboxQuery, projectsQuery } from "@/api";
import { Crate } from "@/components/crate";
import { useHeldActions } from "@/components/sets/held";
import { ErrorState, LoadingState } from "@/components/states";
import { hardError } from "@/lib/errors";
import { decidingSetIds } from "@/lib/held-actions";
import { useLoadMore } from "@/lib/hooks";
import { entryTime, type InboxEntry } from "@/lib/inbox";
import { entrySearch, groupByProject } from "@/lib/start";
import { cn } from "@/lib/utils";

/**
 * Link auf die Seite, wo über den Eintrag entschieden wird: das Set bzw. das Asset (ADR 0029, Abschnitt 2), bei einem
 * Kommentar im Reiter „Kommentare“.
 */
function EntryLink({
  entry,
  className,
  children,
}: {
  entry: InboxEntry;
  className: string;
  children: ReactNode;
}) {
  return entry.kind === "candidate_set" ? (
    <Link
      to="/p/$project/sets/$set"
      params={{ project: entry.projectSlug, set: entry.slug }}
      search={{}}
      className={className}
    >
      {children}
    </Link>
  ) : (
    <Link
      to="/p/$project/a/$asset"
      params={{ project: entry.projectSlug, asset: entry.slug }}
      search={entrySearch(entry)}
      className={className}
    >
      {children}
    </Link>
  );
}

const ROW_LINK =
  "grid min-w-0 gap-0.5 rounded-row px-2.5 py-2 outline-none hover:bg-accent focus-visible:ring-3 focus-visible:ring-ring max-lg:min-h-11";

/** Die Gründe eines Eintrags als Text („Behebt dein Feedback · Erwähnt dich“). */
function useReasons() {
  const { t } = useTranslation();
  return (entry: InboxEntry) =>
    entry.reasons
      .map((reason) => t(`start.reason.${reason}`, { count: entry.counts?.total ?? 0 }))
      .join(" · ");
}

/**
 * Eine Liste von `GET /inbox` in einer Karte: lädt, scheitert mit „Erneut versuchen“, ist leer oder zeigt `children`
 * (die Einträge). Sie scrollt in der Karte; liegt ihr Ende im Blick, lädt sie die nächste Seite (`cursor`), bis keine mehr
 * kommt. Fällt sie aus, bleibt der Rest des Starts, wie er ist.
 */
function ListCard({
  side,
  title,
  empty,
  children,
}: {
  side: InboxSide;
  title: string;
  empty: ReactNode;
  children: (entries: InboxEntry[]) => ReactNode;
}) {
  const id = useId();
  const list = useInfiniteQuery(inboxQuery(side));
  const total = useQuery(inboxCountsQuery).data?.[side];
  const { hasNextPage, isFetchingNextPage, isFetchNextPageError, fetchNextPage } = list;
  // Sets, über die gerade eine Entscheidung zurückgehalten wird (ADR 0020), sind für den Menschen schon erledigt.
  const held = useHeldActions();
  const entries = useMemo(() => {
    const deciding = side === "me" ? decidingSetIds(held) : new Set<string>();
    const loaded = list.data?.pages.flatMap((page) => page.items) ?? [];
    return loaded.filter((entry) => !deciding.has(entry.assetId));
  }, [list.data, held, side]);
  const more = useLoadMore(
    () => void fetchNextPage(),
    hasNextPage && !isFetchingNextPage && !isFetchNextPageError,
  );

  return (
    <section
      aria-labelledby={id}
      data-slot={`start-${side}`}
      className="grid min-w-0 gap-2 rounded-panel bg-card p-4 shadow-edge ring-1 ring-border"
    >
      <h2 id={id} className="flex items-center gap-2 font-heading font-bold text-base">
        {title}{" "}
        {!!total && (
          <span className="mono rounded-pill bg-secondary px-2 font-semibold text-muted-foreground text-xs">
            {total}
          </span>
        )}
      </h2>
      {list.isPending ? (
        <LoadingState rows={3} rowClassName="h-12" />
      ) : hardError(list) ? (
        <ErrorState error={list.error} onRetry={() => void list.refetch()} />
      ) : entries.length === 0 && !hasNextPage ? (
        empty
      ) : (
        <div className="-mx-2 max-h-[26rem] overflow-y-auto px-2 py-0.5">
          {children(entries)}
          {isFetchNextPageError ? (
            <ErrorState error={list.error} onRetry={() => void fetchNextPage()} />
          ) : hasNextPage ? (
            <div ref={more}>
              <LoadingState rows={1} rowClassName="h-10" />
            </div>
          ) : null}
        </div>
      )}
    </section>
  );
}

/**
 * „Fragen an dich“ (ADR 0029, früher „Wartet auf dich“, ADR 0021): die Einträge nach Projekt gruppiert (Kiste und Name),
 * je Titel und Grund, verlinkt auf die Seite des Assets bzw. Sets. Leer ein ruhiger Satz.
 */
export function QuestionsCard() {
  const { t } = useTranslation();
  const projects = useQuery(projectsQuery).data;
  const reasons = useReasons();
  return (
    <ListCard
      side="me"
      title={t("start.questions.title")}
      empty={
        <div className="grid gap-2">
          <p className="flex items-center gap-2 font-semibold text-state-game-fg">
            <CheckIcon className="size-4" aria-hidden />
            {t("start.questions.empty")}
          </p>
          <p className="text-muted-foreground type-meta">{t("start.questions.hint")}</p>
        </div>
      }
    >
      {(entries) => (
        <div className="grid gap-3">
          {groupByProject(entries).map((group) => {
            const project = projects?.find((p) => p.id === group.projectId);
            return (
              <section
                key={group.projectId}
                aria-label={project?.name ?? group.projectSlug}
                data-crate={project?.color}
                className="grid gap-0.5"
              >
                <h3 className="flex min-w-0 items-center gap-2 px-2.5 font-semibold text-muted-foreground text-xs">
                  <Crate color={project?.color} size="xs" />
                  <span className="truncate">{project?.name ?? group.projectSlug}</span>
                </h3>
                <ul className="grid gap-0.5">
                  {group.entries.map((entry) => (
                    <li key={entry.assetId}>
                      <EntryLink entry={entry} className={ROW_LINK}>
                        <span className="truncate font-semibold text-sm">{entry.name}</span>
                        <span className="text-muted-foreground text-xs">{reasons(entry)}</span>
                      </EntryLink>
                    </li>
                  ))}
                </ul>
              </section>
            );
          })}
        </div>
      )}
    </ListCard>
  );
}

/**
 * „Bei Claude“ (früher „Wartet auf Agenten“): je Eintrag der Agent als abgerundetes Quadrat (ADR 0012), Titel, Projekt,
 * Grund und Datum, verlinkt auf die Seite des Sets bzw. Assets.
 */
export function ClaudeCard() {
  const { t, i18n } = useTranslation();
  const projects = useQuery(projectsQuery).data;
  const reasons = useReasons();
  return (
    <ListCard
      side="agents"
      title={t("start.claude.title")}
      empty={<p className="text-muted-foreground type-meta">{t("start.claude.empty")}</p>}
    >
      {(entries) => (
        <ul className="grid gap-0.5">
          {entries.map((entry) => {
            const project = projects?.find((p) => p.id === entry.projectId);
            return (
              <li key={entry.assetId}>
                <EntryLink
                  entry={entry}
                  className={cn(ROW_LINK, "grid-cols-[28px_minmax(0,1fr)_auto] gap-x-2.5")}
                >
                  <span
                    aria-hidden
                    className="row-span-2 grid size-7 place-items-center rounded-[8px] bg-secondary text-muted-foreground"
                  >
                    <BotIcon className="size-4" />
                  </span>
                  <span className="font-semibold text-sm leading-snug [overflow-wrap:anywhere]">
                    {entry.name}
                  </span>
                  <time dateTime={entry.changedAt} className="text-muted-foreground text-xs">
                    {entryTime(entry.changedAt, i18n.resolvedLanguage)}
                  </time>
                  <span className="col-span-2 col-start-2 text-muted-foreground text-xs">
                    {project?.name ?? entry.projectSlug} · {reasons(entry)}
                  </span>
                </EntryLink>
              </li>
            );
          })}
        </ul>
      )}
    </ListCard>
  );
}
