import type { Project } from "@kiste/api";
import { createFileRoute, Link } from "@tanstack/react-router";
import { PlayIcon, UploadIcon } from "lucide-react";
import { useTranslation } from "react-i18next";
import { CastList, type StartPass } from "@/components/cast/cast-list";
import { ProjectHeading, ProjectLoader, ProjectTabs } from "@/components/project-frame";
import { Button } from "@/components/ui/button";
import { FileDropZone, FilePickerButton } from "@/components/uploads/file-input";
import { useUploadQueue } from "@/components/uploads/use-uploads";
import { useCan } from "@/lib/can";
import { parseCastSearch } from "@/lib/cast";

/**
 * Die Projektseite ist die Besetzung (ADR 0025, Abschnitt 1): jedes Asset des Projekts einmal, nach seinem Zustand. Der
 * Kopf (ADR 0029, Abschnitt 6) trägt die Projektfarbe, „Durchgang starten · n“ und „Hochladen“; die bisherige Ansicht
 * (Bibliothek mit Projektfilter) erreicht das Suchfeld über der Liste (`/bibliothek?project=<slug>&q=…`).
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
        // Neu je Projekt: Hinweis, Suchbegriff und die zuletzt gezeigten Zahlen gehören dem Projekt, nicht der Route.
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
  // Hochladen braucht die Rolle Bearbeiter; ohne sie bleibt die Drop-Zone nur, damit der Browser die Datei nicht öffnet.
  const mayWrite = useCan(project.slug, "write");

  // Jede Datei wird ein neues Asset dieses Projekts, ob gezogen oder gewählt.
  const addFiles = (files: File[]) => queue.add(files, { kind: "asset", project: project.slug });
  return (
    // Die Projektfarbe gilt für die ganze Seite: Kiste, Tasten der Variante `crate`, Rand des Bestandsstreifens.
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
              {pass && <StartPassButton project={project.slug} pass={pass} />}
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

/** „Durchgang starten · n“ in Projektfarbe (Button-Variante `crate`); nimmt den Typfilter der Liste mit. */
function StartPassButton({ project, pass }: { project: string; pass: StartPass }) {
  const { t } = useTranslation();
  return (
    <Button asChild variant="crate">
      <Link
        to="/p/$project/durchgang"
        params={{ project }}
        search={{ type: pass.type, at: undefined }}
        aria-label={t("cast.startPassLabel", { count: pass.count })}
      >
        <PlayIcon className="fill-current" />
        {t("cast.startPass")}
        <span className="mono rounded-full bg-black/15 px-2 text-xs">{pass.count}</span>
      </Link>
    </Button>
  );
}
