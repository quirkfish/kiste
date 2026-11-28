import type { Project } from "@kiste/api";
import { createFileRoute, Link } from "@tanstack/react-router";
import { SearchIcon, UploadIcon } from "lucide-react";
import { useTranslation } from "react-i18next";
import { CastList } from "@/components/cast/cast-list";
import { ProjectHeading, ProjectLoader, ProjectTabs } from "@/components/project-frame";
import { Button } from "@/components/ui/button";
import { FileDropZone, FilePickerButton } from "@/components/uploads/file-input";
import { useUploadQueue } from "@/components/uploads/use-uploads";
import { useCan } from "@/lib/can";
import { parseCastSearch } from "@/lib/cast";
import { LIBRARY } from "@/lib/nav";

/**
 * Die Projektseite ist die Besetzung (ADR 0025, Abschnitt 1): jedes Asset des Projekts einmal, nach seinem Zustand. Die
 * bisherige Ansicht (Bibliothek mit Projektfilter) liegt unter `/bibliothek?project=<slug>` und ist von hier verlinkt.
 */
export const Route = createFileRoute("/_app/p/$project/")({
  validateSearch: parseCastSearch,
  component: ProjectPage,
});

function ProjectPage() {
  const { project: slug } = Route.useParams();
  return (
    <ProjectLoader slug={slug}>{(project) => <ProjectCast project={project} />}</ProjectLoader>
  );
}

function ProjectCast({ project }: { project: Project }) {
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
        <div className="ml-auto flex flex-wrap gap-2">
          <Button asChild variant="outline">
            <Link to={LIBRARY} search={{ project: project.slug }}>
              <SearchIcon />
              {t("cast.library")}
            </Link>
          </Button>
          {mayWrite && (
            <FilePickerButton multiple onFiles={addFiles}>
              <UploadIcon />
              {t("uploads.choose")}
            </FilePickerButton>
          )}
        </div>
      </ProjectHeading>
      <ProjectTabs slug={project.slug} />
      <div className="mt-6">
        <CastList
          project={project.slug}
          projectName={project.name}
          search={search}
          onSearchChange={(next) => void navigate({ search: next })}
        />
      </div>
    </>
  );
}
