import { useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { UploadIcon } from "lucide-react";
import { useTranslation } from "react-i18next";
import { projectQuery } from "@/api";
import { AssetBrowser } from "@/components/asset-browser";
import { ErrorState, LoadingState, NotFound } from "@/components/states";
import { Badge } from "@/components/ui/badge";
import { FileDropZone, FilePickerButton } from "@/components/uploads/file-input";
import { useUploadQueue } from "@/components/uploads/use-uploads";
import { parseAssetSearch } from "@/lib/asset-search";
import { hardError, isNotFound } from "@/lib/errors";

export const Route = createFileRoute("/_app/p/$project/")({
  validateSearch: parseAssetSearch,
  component: ProjectPage,
});

function ProjectPage() {
  const { t } = useTranslation();
  const { project: slug } = Route.useParams();
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  const project = useQuery(projectQuery(slug));
  const queue = useUploadQueue();

  if (project.isPending) return <LoadingState rows={1} className="max-w-md" />;
  if (hardError(project)) {
    return isNotFound(project.error) ? (
      <NotFound />
    ) : (
      <ErrorState error={project.error} onRetry={() => project.refetch()} />
    );
  }
  // Jede Datei wird ein neues Asset dieses Projekts, ob gezogen oder gewählt.
  const addFiles = (files: File[]) => queue.add(files, { kind: "asset", project: slug });
  return (
    <>
      <FileDropZone
        onFiles={addFiles}
        label={t("uploads.dropToProject", { project: project.data.name })}
      />
      <div className="flex flex-wrap items-center gap-2">
        <h1 className="font-semibold text-2xl">{project.data.name}</h1>
        {project.data.archivedAt && <Badge>{t("projects.archived")}</Badge>}
        <FilePickerButton multiple onFiles={addFiles} className="ml-auto">
          <UploadIcon />
          {t("uploads.choose")}
        </FilePickerButton>
      </div>
      {project.data.description && (
        <p className="mt-2 max-w-prose whitespace-pre-line text-muted-foreground">
          {project.data.description}
        </p>
      )}
      <div className="mt-6">
        <AssetBrowser
          project={slug}
          search={search}
          onSearchChange={(next) => void navigate({ search: next })}
        />
      </div>
    </>
  );
}
