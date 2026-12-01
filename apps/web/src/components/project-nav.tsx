import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { castSidebarQuery, projectsQuery } from "@/api";
import { useProjectNew } from "@/components/cast/use-new";
import { Crate } from "@/components/crate";
import { Count, NavSection, PROJECT_ITEM, QUIET_ITEM, useNavScope } from "@/components/nav-parts";
import { ErrorState } from "@/components/states";
import { Skeleton } from "@/components/ui/skeleton";
import { hardError } from "@/lib/errors";
import { sidebarProjects } from "@/lib/nav";
import { useNoProjects } from "@/lib/projects";

/**
 * Sidebar (ADR 0029, section 1): the active projects with assets, by name, each with a crate in the project colour,
 * name and a quiet "n new"; the current project fully in its colour. The empty ones are summarized in the row
 * "n empty projects", which leads to Start, where they appear as chips. Creating and restoring happen on Start, editing
 * and archiving in the project settings.
 */
export function ProjectNav({ onNavigate }: { onNavigate: () => void }) {
  const { t } = useTranslation();
  const projects = useQuery(projectsQuery);
  const cast = useQuery(castSidebarQuery);
  const scope = useNavScope();
  const noAccess = useNoProjects();
  const news = useProjectNew();
  const { listed, empty } = sidebarProjects(projects.data ?? [], cast.data, scope?.project);
  const noneActive = projects.data !== undefined && listed.length === 0 && empty === 0;
  const list = useRef<HTMLUListElement>(null);
  // With many projects the middle of the sidebar scrolls: the current project scrolls into view once it is there.
  const current = listed.find((project) => project.slug === scope?.project)?.id;
  useEffect(() => {
    if (!current) return;
    list.current
      ?.querySelector(`[data-project-id="${current}"]`)
      // `?.()`: jsdom does not know `scrollIntoView`.
      ?.scrollIntoView?.({ block: "nearest" });
  }, [current]);

  return (
    <NavSection label={t("nav.projects")}>
      {projects.isPending && (
        <div role="status" aria-label={t("common.loading")} className="grid gap-[7px]">
          <Skeleton className="h-12 rounded-button" />
          <Skeleton className="h-12 rounded-button" />
          <Skeleton className="h-12 rounded-button" />
        </div>
      )}
      {hardError(projects) && (
        <ErrorState error={projects.error} onRetry={() => projects.refetch()} />
      )}
      {noneActive && (
        <p className="px-3 py-1 text-muted-foreground text-sm">
          {t(noAccess ? "projects.noAccessShort" : "projects.emptyActive")}
        </p>
      )}
      {/* `pb-[3px]`: the last row's edge sticks out below it. */}
      <ul ref={list} className="grid grid-cols-[minmax(0,1fr)] gap-[7px] pb-[3px]">
        {listed.map((project) => (
          <li key={project.id}>
            <Link
              to="/p/$project"
              params={{ project: project.slug }}
              // "exact": the router only reports it active on exactly this address; on the project's other pages and
              // in the library with `?project=`, `scope` marks it.
              activeOptions={{ exact: true, includeSearch: false }}
              aria-current={scope?.project === project.slug ? "page" : undefined}
              data-crate={project.color}
              data-project-id={project.id}
              onClick={onNavigate}
              className={PROJECT_ITEM}
            >
              <Crate color={project.color} />
              <span title={project.name} className="min-w-0 flex-1 truncate">
                {project.name}
              </span>
              <Count
                value={news.byProject(project.slug)?.new}
                calm
                onCrate={scope?.project === project.slug}
                label={t("cast.newShort")}
              />
            </Link>
          </li>
        ))}
        {empty > 0 && (
          <li>
            <Link to="/" onClick={onNavigate} className={QUIET_ITEM}>
              {t("nav.emptyProjects", { count: empty })}
            </Link>
          </li>
        )}
      </ul>
    </NavSection>
  );
}
