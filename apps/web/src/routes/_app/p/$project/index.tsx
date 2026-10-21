import type { Project } from "@kiste/api";
import { createFileRoute } from "@tanstack/react-router";
import { UploadIcon } from "lucide-react";
import { useTranslation } from "react-i18next";
import { AssetBrowser } from "@/components/asset-browser";
import { ProjectHeading, ProjectLoader, ProjectTabs } from "@/components/project-frame";
import { FileDropZone, FilePickerButton } from "@/components/uploads/file-input";
import { useUploadQueue } from "@/components/uploads/use-uploads";
import { parseAssetSearch } from "@/lib/asset-search";
import { useCan } from "@/lib/can";

export const Route = createFileRoute("/_app/p/$project/")({
  validateSearch: parseAssetSearch,
  component: ProjectPage,
});

function ProjectPage() {
  const { project: slug } = Route.useParams();
  return (
    <ProjectLoader slug={slug}>{(project) => <ProjectAssets project={project} />}</ProjectLoader>
  );
}

function ProjectAssets({ project }: { project: Project }) {
  const { t } = useTranslation();
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  const queue = useUploadQueue();
  // Hochladen braucht die Rolle Bearbeiter; ohne sie bleibt die Drop-Zone nur, damit der Browser die Datei nicht öffnet.
  const mayWrite = useCan(project.slug, "write");

  // Jede Datei wird ein neues Asset dieses Projekts, ob gezogen oder gewählt.
  const addFiles = (files: File[]) => queue.add(files, { kind: "asset", project: project.slug });
  return (
    <>
      <FileDropZone
        readOnly={!mayWrite}
        onFiles={addFiles}
        label={t("uploads.dropToProject", { project: project.name })}
      />
      <ProjectHeading project={project}>
        {mayWrite && (
          <FilePickerButton multiple onFiles={addFiles} className="ml-auto">
            <UploadIcon />
            {t("uploads.choose")}
          </FilePickerButton>
        )}
      </ProjectHeading>
      <ProjectTabs slug={project.slug} />
      <div className="mt-6">
        <AssetBrowser
          project={project.slug}
          search={search}
          onSearchChange={(next) => void navigate({ search: next })}
        />
      </div>
    </>
  );
}
