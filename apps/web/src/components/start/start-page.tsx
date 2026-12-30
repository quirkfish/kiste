import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { PlusIcon, SearchIcon } from "lucide-react";
import { type FormEvent, useState } from "react";
import { useTranslation } from "react-i18next";
import { castSidebarQuery, meQuery, projectsQuery } from "@/api";
import { useProjectNew } from "@/components/cast/use-new";
import { ProjectDialog } from "@/components/project-dialog";
import { ArchivedProjects } from "@/components/start/archived-projects";
import { ConnectCard } from "@/components/start/connect-card";
import { EmptyProjects, ProjectWall } from "@/components/start/project-wall";
import { ClaudeCard, QuestionsCard } from "@/components/start/side-lists";
import { EmptyState, ErrorState, LoadingState } from "@/components/states";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { hardError } from "@/lib/errors";
import { LIBRARY } from "@/lib/nav";
import { useNoProjects } from "@/lib/projects";
import { type WallProject, wallOrder } from "@/lib/start";

/** Header: "Start", date, "n new in m projects" and on the right a search field that jumps to the library on ↵ (like ⌘K). */
function StartHeader({ fresh, projects }: { fresh: number; projects: number }) {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const [query, setQuery] = useState("");
  const today = new Intl.DateTimeFormat(i18n.resolvedLanguage, {
    weekday: "long",
    day: "numeric",
    month: "long",
  }).format(new Date());
  function search(event: FormEvent) {
    event.preventDefault();
    const q = query.trim();
    void navigate({ to: LIBRARY, search: q ? { q } : {} });
  }
  return (
    <header className="flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
      <div className="min-w-0">
        <h1 className="type-page-title">{t("start.title")}</h1>
        <p className="mt-1 text-muted-foreground text-sm">
          {today} ·{" "}
          {fresh > 0
            ? t("start.summary", {
                count: fresh,
                projects: t("start.projects", { count: projects }),
              })
            : t("start.nothingNew")}
        </p>
      </div>
      {/* `<search>`: a "search" landmark for screen readers. */}
      <search className="w-full lg:w-[min(26rem,45%)]">
        <form onSubmit={search} className="relative">
          <SearchIcon
            aria-hidden
            className="pointer-events-none absolute top-1/2 left-3.5 size-4 -translate-y-1/2 text-muted-foreground"
          />
          <Input
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            aria-label={t("start.search.label")}
            placeholder={t("start.search.placeholder")}
            className="h-11 pl-10"
          />
        </form>
      </search>
    </header>
  );
}

/**
 * The start page (ADR 0029, section 2): on the left the project wall with "Empty" and "Archived (n)", on the right
 * "Questions for you" and "With agents"; on phones one column, the side column below the wall. Replaces the former
 * entry page and `/projekte`.
 *
 * The wall's counts come from the sidebar's query (`castSidebarQuery`, not a second one), name, colour and description
 * from `GET /projects`. If either fails, the wall shows the error with "Try again" and the side column stays; if
 * `GET /inbox` fails, the same applies the other way round (`ListCard`).
 */
export function StartPage() {
  const { t } = useTranslation();
  const projects = useQuery(projectsQuery);
  const cast = useQuery(castSidebarQuery);
  const isAdmin = useQuery(meQuery).data?.isAdmin ?? false;
  const noAccess = useNoProjects();
  const news = useProjectNew();

  const active = projects.data?.filter((p) => !p.archivedAt) ?? [];
  const archived = projects.data?.filter((p) => p.archivedAt) ?? [];
  const items: WallProject[] = active.flatMap((project) => {
    const item = cast.data?.find((c) => c.projectId === project.id);
    return item
      ? [
          {
            project,
            counts: item.counts,
            synced: item.syncedAt !== null,
            fresh: news.byProject(project.id)?.new ?? 0,
          },
        ]
      : [];
  });
  const wall = wallOrder(items);
  const filled = new Set(wall.map((item) => item.project.id));
  const empty = active.filter((project) => !filled.has(project.id));
  const fresh = wall.reduce((sum, item) => sum + item.fresh, 0);
  const freshProjects = wall.filter((item) => item.fresh > 0).length;

  const failed = hardError(projects) ? projects : hardError(cast) ? cast : undefined;

  return (
    // `minmax(0, 1fr)`: a long name must not push a column beyond the page width (phone).
    <div className="grid grid-cols-[minmax(0,1fr)] gap-6">
      <StartHeader fresh={fresh} projects={freshProjects} />
      <ConnectCard />
      <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-5 lg:grid-cols-[minmax(0,1fr)_18.75rem]">
        <section
          aria-labelledby="start-wall"
          className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-4"
        >
          <h2 id="start-wall" className="sr-only">
            {t("start.wall.label")}
          </h2>
          {projects.isPending || cast.isPending ? (
            <LoadingState
              rows={2}
              className="grid-cols-[repeat(auto-fill,minmax(min(19rem,100%),1fr))]"
              rowClassName="h-64 rounded-tile"
            />
          ) : failed ? (
            <ErrorState error={failed.error} onRetry={() => void failed.refetch()} />
          ) : noAccess ? (
            <EmptyState title={t("start.noAccess.title")} hint={t("start.noAccess.hint")} />
          ) : active.length === 0 ? (
            <EmptyState
              // Only archived projects: those are listed below, with "Restore".
              title={t(archived.length > 0 ? "projects.emptyActive" : "start.noProjects.title")}
              hint={isAdmin ? t("start.noProjects.hint", { action: t("projects.new") }) : undefined}
            >
              {isAdmin && (
                <ProjectDialog>
                  <Button>
                    <PlusIcon />
                    {t("projects.new")}
                  </Button>
                </ProjectDialog>
              )}
            </EmptyState>
          ) : (
            <>
              {wall.length > 0 && <ProjectWall items={wall} />}
              <EmptyProjects projects={empty} mayCreate={isAdmin} />
            </>
          )}
          <ArchivedProjects projects={archived} />
        </section>
        <aside
          aria-label={t("start.side")}
          className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-4"
        >
          <QuestionsCard />
          <ClaudeCard />
        </aside>
      </div>
    </div>
  );
}
