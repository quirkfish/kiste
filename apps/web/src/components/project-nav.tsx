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
 * Seitenleiste (ADR 0029, Abschnitt 1): die aktiven Projekte mit Assets, nach Name, je mit Kiste in Projektfarbe, Name und
 * ruhig „n neu“; das aktuelle Projekt ganz in seiner Farbe. Die leeren fasst die Zeile „n leere Projekte“ zusammen, sie
 * führt zum Start, wo sie als Chips stehen. Anlegen und Wiederherstellen stehen auf dem Start, Bearbeiten und Archivieren
 * in den Einstellungen des Projekts.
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
  // Bei vielen Projekten scrollt die Mitte der Seitenleiste: Das aktuelle Projekt rückt in Sicht, sobald es dasteht.
  const current = listed.find((project) => project.slug === scope?.project)?.id;
  useEffect(() => {
    if (!current) return;
    list.current
      ?.querySelector(`[data-project-id="${current}"]`)
      // `?.()`: jsdom kennt `scrollIntoView` nicht.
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
      {/* `pb-[3px]`: Die Kante der letzten Zeile ragt unter ihr heraus. */}
      <ul ref={list} className="grid grid-cols-[minmax(0,1fr)] gap-[7px] pb-[3px]">
        {listed.map((project) => (
          <li key={project.id}>
            <Link
              to="/p/$project"
              params={{ project: project.slug }}
              // „exact“: Der Router meldet ihn nur auf genau dieser Adresse als aktiv; auf den übrigen Seiten des Projekts
              // und in der Bibliothek mit `?project=` markiert ihn `scope`.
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
