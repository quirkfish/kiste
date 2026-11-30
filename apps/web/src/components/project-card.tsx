import type { Project } from "@kiste/api";
import { Link } from "@tanstack/react-router";
import { ArchiveIcon, ArchiveRestoreIcon, PencilIcon } from "lucide-react";
import { useTranslation } from "react-i18next";
import { ProjectDialog } from "@/components/project-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useCan } from "@/lib/can";
import { markdownToPlainText } from "@/lib/markdown-text";

/**
 * Karte in der Projektübersicht. Bearbeiten und Archivieren bzw. Wiederherstellen nur für Projekt-Admins dieses Projekts
 * und globale Admins (ADR 0016); sonst bleibt sie ein Link mit Namen, Beschreibung (Markdown als Klartext, ADR 0029) und
 * der Marke „Archiviert“.
 */
export function ProjectCard({
  project,
  busy,
  onArchive,
}: {
  project: Project;
  busy: boolean;
  /** `true` archiviert, `false` stellt wieder her. */
  onArchive: (archived: boolean) => void;
}) {
  const { t } = useTranslation();
  const archived = project.archivedAt !== null;
  const name = project.name;
  const mayManage = useCan(project.slug, "manage");

  return (
    <li className="flex min-w-0 flex-col gap-2 rounded-xl border bg-card p-4 text-card-foreground">
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <Link
            to="/p/$project"
            params={{ project: project.slug }}
            className="block truncate font-medium hover:underline max-lg:py-2.5"
          >
            {name}
          </Link>
          <p className="truncate text-muted-foreground text-xs">{project.slug}</p>
        </div>
        {archived && <Badge>{t("projects.archived")}</Badge>}
      </div>
      {project.description && (
        <p className="line-clamp-3 text-muted-foreground text-sm">
          {markdownToPlainText(project.description)}
        </p>
      )}
      {mayManage && (
        <div className="mt-auto flex flex-wrap gap-1 pt-1">
          <ProjectDialog project={project}>
            <Button variant="ghost" size="sm" aria-label={t("projects.editLabel", { name })}>
              <PencilIcon />
              {t("projects.edit")}
            </Button>
          </ProjectDialog>
          <Button
            variant="ghost"
            size="sm"
            disabled={busy}
            aria-label={t(archived ? "projects.restoreLabel" : "projects.archiveLabel", { name })}
            onClick={() => onArchive(!archived)}
          >
            {archived ? <ArchiveRestoreIcon /> : <ArchiveIcon />}
            {t(archived ? "projects.restore" : "projects.archive")}
          </Button>
        </div>
      )}
    </li>
  );
}
