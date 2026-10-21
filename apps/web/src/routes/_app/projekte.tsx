import { type Project, unwrap } from "@kiste/api";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { PlusIcon } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { client, meQuery, PROJECTS_KEY, projectsQuery } from "@/api";
import { FormError } from "@/components/form";
import { ProjectCard } from "@/components/project-card";
import { ProjectDialog } from "@/components/project-dialog";
import { EmptyState, ErrorState, LoadingState } from "@/components/states";
import { Button } from "@/components/ui/button";
import { hardError } from "@/lib/errors";
import { useNoProjects } from "@/lib/projects";

export const Route = createFileRoute("/_app/projekte")({ component: ProjectsPage });

// So viele Spalten, wie mit mindestens 16rem Breite passen; auf dem Handy eine.
const GRID = "grid grid-cols-[repeat(auto-fill,minmax(min(16rem,100%),1fr))] gap-3";

function ProjectsPage() {
  const { t } = useTranslation();
  const projects = useQuery(projectsQuery);
  // Projekte anlegen dürfen nur globale Admins (ADR 0016); `me` steht schon vor der Liste fest, der Knopf flackert nicht.
  const isAdmin = useQuery(meQuery).data?.isAdmin ?? false;

  return (
    <>
      <div className="mb-4 flex flex-wrap items-center gap-x-4 gap-y-2">
        <h1 className="font-semibold text-2xl">{t("projects.title")}</h1>
        {isAdmin && (
          <ProjectDialog>
            <Button className="ml-auto">
              <PlusIcon />
              {t("projects.new")}
            </Button>
          </ProjectDialog>
        )}
      </div>
      {projects.isPending ? (
        <LoadingState className={GRID} />
      ) : hardError(projects) ? (
        <ErrorState error={projects.error} onRetry={() => projects.refetch()} />
      ) : (
        <ProjectList projects={projects.data} />
      )}
    </>
  );
}

function ProjectList({ projects }: { projects: Project[] }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [showArchived, setShowArchived] = useState(false);

  const setArchived = useMutation({
    mutationFn: async ({ id, archived }: { id: string; archived: boolean }) => {
      const params = { params: { path: { project: id } } };
      return unwrap(
        archived
          ? await client.api.POST("/projects/{project}/archive", params)
          : await client.api.POST("/projects/{project}/unarchive", params),
      );
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: PROJECTS_KEY }),
  });

  const active = projects.filter((p) => !p.archivedAt);
  const archived = projects.filter((p) => p.archivedAt);
  const visible = showArchived ? [...active, ...archived] : active;
  const noProjects = projects.length === 0;
  // Ohne Mitgliedschaft und ohne Admin-Rechte: weder etwas zu sehen noch etwas anzulegen.
  const noAccess = useNoProjects();

  return (
    <>
      <FormError error={setArchived.error} />
      {archived.length > 0 && (
        <label className="mb-3 flex w-fit items-center gap-2 text-sm max-lg:min-h-11">
          <input
            type="checkbox"
            checked={showArchived}
            onChange={(e) => setShowArchived(e.target.checked)}
          />
          {t("projects.showArchived", { count: archived.length })}
        </label>
      )}
      {noAccess ? (
        <EmptyState title={t("projects.noAccess.title")} hint={t("projects.noAccess.hint")} />
      ) : visible.length === 0 ? (
        <EmptyState
          title={t(noProjects ? "projects.empty" : "projects.emptyActive")}
          hint={noProjects ? t("projects.emptyHint", { action: t("projects.new") }) : undefined}
        />
      ) : (
        <ul className={GRID}>
          {visible.map((project) => (
            <ProjectCard
              key={project.id}
              project={project}
              busy={setArchived.isPending}
              onArchive={(archived) => setArchived.mutate({ id: project.id, archived })}
            />
          ))}
        </ul>
      )}
    </>
  );
}
