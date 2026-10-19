import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { projectsQuery } from "@/api";
import { ErrorState } from "@/components/states";
import { Skeleton } from "@/components/ui/skeleton";
import { hardError } from "@/lib/errors";

/** Seitenleiste: die aktiven Projekte, jedes verlinkt auf `/p/<slug>`. */
export function ProjectNav({ onNavigate }: { onNavigate: () => void }) {
  const { t } = useTranslation();
  return (
    <>
      <h2 className="px-2 pb-1 font-medium text-muted-foreground text-xs uppercase">
        {t("nav.projects")}
      </h2>
      <ProjectLinks onNavigate={onNavigate} />
    </>
  );
}

function ProjectLinks({ onNavigate }: { onNavigate: () => void }) {
  const { t } = useTranslation();
  const projects = useQuery(projectsQuery);

  if (projects.isPending) {
    return (
      <div role="status" aria-label={t("common.loading")} className="grid gap-1">
        <Skeleton className="h-7" />
        <Skeleton className="h-7" />
        <Skeleton className="h-7" />
      </div>
    );
  }
  if (hardError(projects)) {
    return <ErrorState error={projects.error} onRetry={() => projects.refetch()} />;
  }
  const active = projects.data.filter((p) => !p.archivedAt);
  if (active.length === 0) {
    return <p className="px-2 text-muted-foreground text-sm">{t("projects.emptyActive")}</p>;
  }
  return (
    <ul className="flex flex-col gap-0.5">
      {active.map((project) => (
        <li key={project.id}>
          <Link
            to="/p/$project"
            params={{ project: project.slug }}
            onClick={onNavigate}
            className="block truncate rounded-md px-2 py-1.5 text-sm hover:bg-sidebar-accent hover:text-sidebar-accent-foreground"
            activeProps={{ className: "bg-sidebar-accent font-medium" }}
          >
            {project.name}
          </Link>
        </li>
      ))}
    </ul>
  );
}
