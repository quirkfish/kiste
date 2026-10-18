import { useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { projectQuery } from "@/api";
import { ErrorState, LoadingState, NotFound } from "@/components/states";
import { Badge } from "@/components/ui/badge";
import { isNotFound } from "@/lib/errors";

export const Route = createFileRoute("/_app/p/$project/")({ component: ProjectPage });

function ProjectPage() {
  const { t } = useTranslation();
  const { project: slug } = Route.useParams();
  const project = useQuery(projectQuery(slug));

  if (project.isPending) return <LoadingState rows={1} className="max-w-md" />;
  if (project.isError) {
    return isNotFound(project.error) ? (
      <NotFound />
    ) : (
      <ErrorState error={project.error} onRetry={() => project.refetch()} />
    );
  }
  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <h1 className="font-semibold text-2xl">{project.data.name}</h1>
        {project.data.archivedAt && <Badge>{t("projects.archived")}</Badge>}
      </div>
      {project.data.description && (
        <p className="mt-2 max-w-prose whitespace-pre-line text-muted-foreground">
          {project.data.description}
        </p>
      )}
      {/* Platzhalter, die Asset-Liste kommt mit #37 */}
      <p className="mt-6 text-muted-foreground text-sm">{t("projects.assetsPlaceholder")}</p>
    </>
  );
}
