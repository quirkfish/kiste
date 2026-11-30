import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { projectsQuery } from "@/api";
import { useProjectNew } from "@/components/cast/use-new";
import { Count, NAV_ITEM, NavSection, useNavScope } from "@/components/nav-parts";
import { ErrorState } from "@/components/states";
import { Skeleton } from "@/components/ui/skeleton";
import { hardError } from "@/lib/errors";
import { useNoProjects } from "@/lib/projects";

/**
 * Seitenleiste: die aktiven Projekte mit Link auf ihre Seite (`/p/<slug>`, die Besetzung, ADR 0025). Anlegen und
 * Wiederherstellen stehen auf dem Start, Bearbeiten und Archivieren in den Einstellungen des Projekts (ADR 0029).
 */
export function ProjectNav({ onNavigate }: { onNavigate: () => void }) {
  const { t } = useTranslation();
  const projects = useQuery(projectsQuery);
  const scope = useNavScope();
  const active = projects.data?.filter((p) => !p.archivedAt);
  const noAccess = useNoProjects();
  const news = useProjectNew();

  return (
    <NavSection label={t("nav.projects")}>
      {projects.isPending && (
        <div role="status" aria-label={t("common.loading")} className="grid gap-1">
          <Skeleton className="h-9" />
          <Skeleton className="h-9" />
          <Skeleton className="h-9" />
        </div>
      )}
      {hardError(projects) && (
        <ErrorState error={projects.error} onRetry={() => projects.refetch()} />
      )}
      {active?.length === 0 && (
        <p className="px-2.5 py-1 text-muted-foreground text-sm">
          {t(noAccess ? "projects.noAccessShort" : "projects.emptyActive")}
        </p>
      )}
      <ul className="grid gap-0.5">
        {active?.map((project) => (
          <li key={project.id}>
            <Link
              to="/p/$project"
              params={{ project: project.slug }}
              // „exact“: Der Router meldet ihn nur auf genau dieser Adresse als aktiv; auf den übrigen Seiten des Projekts
              // und in der Bibliothek mit `?project=` markiert ihn `scope`.
              activeOptions={{ exact: true, includeSearch: false }}
              aria-current={scope?.project === project.slug ? "page" : undefined}
              onClick={onNavigate}
              className={NAV_ITEM}
            >
              <span
                aria-hidden
                className="grid size-5 shrink-0 place-items-center rounded-md bg-sidebar-border font-bold text-[11px] text-foreground"
              >
                {Array.from(project.name)[0]?.toUpperCase()}
              </span>
              <span className="truncate">{project.name}</span>
              <Count value={news.byProject(project.slug)?.new} calm label={t("cast.newShort")} />
            </Link>
          </li>
        ))}
      </ul>
    </NavSection>
  );
}
