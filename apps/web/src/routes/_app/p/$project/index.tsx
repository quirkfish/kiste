import type { Project } from "@quirkfish/kiste-api";
import { createFileRoute } from "@tanstack/react-router";
import { UploadIcon } from "lucide-react";
import { useTranslation } from "react-i18next";
import { CastList } from "@/components/cast/cast-list";
import { StartPassLink } from "@/components/cast/start-pass-link";
import { ProjectHeading, ProjectLoader, ProjectTabs } from "@/components/project-frame";
import { FileDropZone, FilePickerButton } from "@/components/uploads/file-input";
import { useUploadQueue } from "@/components/uploads/use-uploads";
import { useCan } from "@/lib/can";
import { parseCastSearch } from "@/lib/cast";

/**
 * The project page is the cast (ADR 0025, section 1): every asset of the project once, by its state. The header (ADR 0029,
 * section 6) carries the project colour, "Start pass · n" and "Upload"; the previous view (library with project filter)
 * is reached through the search field above the list (`/library?project=<slug>&q=…`).
 */
export const Route = createFileRoute("/_app/p/$project/")({
  validateSearch: parseCastSearch,
  component: ProjectPage,
});

function ProjectPage() {
  const { project: slug } = Route.useParams();
  return (
    <ProjectLoader slug={slug}>
      {
        // New per project: hint, search term and the counts shown last belong to the project, not to the route.
        (project) => <ProjectCast key={project.id} project={project} />
      }
    </ProjectLoader>
  );
}

function ProjectCast({ project }: { project: Project }) {
  const { t } = useTranslation();
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  const queue = useUploadQueue();
  // Uploading needs the editor role; without it the drop zone stays only so the browser does not open the file.
  const mayWrite = useCan(project.slug, "write");

  // Every file becomes a new asset of this project, whether dragged or chosen.
  const addFiles = (files: File[]) => queue.add(files, { kind: "asset", project: project.slug });
  return (
    // The project colour applies to the whole page: crate, buttons of the `crate` variant, edge of the inventory strip.
    <div data-crate={project.color} className="contents">
      <FileDropZone
        readOnly={!mayWrite}
        onFiles={addFiles}
        label={t("uploads.dropToProject", { project: project.name })}
      />
      <CastList
        project={project.slug}
        projectName={project.name}
        search={search}
        onSearchChange={(next) => void navigate({ search: next })}
        head={(pass) => (
          <div>
            <ProjectHeading project={project}>
              {pass && <StartPassLink project={project.slug} count={pass.count} type={pass.type} />}
              {mayWrite && (
                <FilePickerButton multiple onFiles={addFiles}>
                  <UploadIcon />
                  {t("uploads.choose")}
                </FilePickerButton>
              )}
            </ProjectHeading>
            <ProjectTabs slug={project.slug} />
          </div>
        )}
      />
    </div>
  );
}
