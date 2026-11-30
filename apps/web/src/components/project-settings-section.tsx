import { type Project, unwrap } from "@kiste/api";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ArchiveIcon, ArchiveRestoreIcon } from "lucide-react";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { client, PROJECTS_KEY } from "@/api";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { FormError } from "@/components/form";
import { ProjectForm } from "@/components/project-form";
import { Button } from "@/components/ui/button";

/**
 * Abschnitt „Projekt“ der Projekteinstellungen (ADR 0029, Abschnitt 2): Name, Beschreibung (Markdown) und Farbe ändern,
 * dazu Archivieren mit Rückfrage und Wiederherstellen. Die Adresse (`/p/<slug>`) steht nur als Information da: Die Web-UI
 * ändert den Slug nie (ADR 0016). Nur für Projekt-Admins und globale Admins gerendert; der Server antwortet allen anderen
 * mit 403.
 */
export function ProjectSettingsSection({ project }: { project: Project }) {
  const { t } = useTranslation();

  return (
    // In der gespeicherten Projektfarbe (ADR 0029, Abschnitt 3): „Speichern“ ist die primäre Taste der Projektseite.
    <section
      aria-labelledby="project-settings-title"
      data-crate={project.color}
      className="grid gap-4"
    >
      <h2 id="project-settings-title" className="font-semibold text-xl">
        {t("projectSettings.title")}
      </h2>
      <dl className="grid gap-1" data-slot="project-address">
        <dt className="font-medium text-sm">{t("projectSettings.address")}</dt>
        <dd className="break-all font-mono text-sm">/p/{project.slug}</dd>
        <dd className="text-muted-foreground text-xs">{t("projectSettings.addressHint")}</dd>
      </dl>
      <ProjectForm
        project={project}
        withColor
        actions={(pending, saved) => (
          <div className="flex flex-wrap items-center gap-3">
            <Button type="submit" variant="crate" disabled={pending}>
              {t("common.save")}
            </Button>
            <p role="status" className="text-muted-foreground text-sm">
              {saved ? t("projectSettings.saved") : ""}
            </p>
          </div>
        )}
      />
      <ArchivePanel project={project} />
    </section>
  );
}

/** Archivieren (mit Rückfrage) oder, bei einem archivierten Projekt, Wiederherstellen (sofort, es lässt sich umkehren). */
function ArchivePanel({ project }: { project: Project }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const button = useRef<HTMLButtonElement>(null);
  const [asking, setAsking] = useState(false);
  const archived = project.archivedAt !== null;
  const name = project.name;

  const setArchived = useMutation({
    mutationFn: async (archive: boolean) => {
      const params = { params: { path: { project: project.id } } };
      return unwrap(
        archive
          ? await client.api.POST("/projects/{project}/archive", params)
          : await client.api.POST("/projects/{project}/unarchive", params),
      );
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: PROJECTS_KEY });
      setAsking(false);
    },
  });

  return (
    <div className="mt-2 grid gap-2 rounded-row border p-4">
      <h3 className="font-semibold">{t("projectSettings.archiveTitle")}</h3>
      <p className="text-muted-foreground text-sm">
        {t(archived ? "projectSettings.archivedHint" : "projectSettings.archiveHint")}
      </p>
      <div>
        <Button
          ref={button}
          type="button"
          variant="outline"
          disabled={setArchived.isPending}
          aria-label={t(archived ? "projects.restoreLabel" : "projects.archiveLabel", { name })}
          onClick={() => {
            if (archived) setArchived.mutate(false);
            else {
              setArchived.reset();
              setAsking(true);
            }
          }}
        >
          {archived ? <ArchiveRestoreIcon /> : <ArchiveIcon />}
          {t(archived ? "projects.restore" : "projects.archive")}
        </Button>
      </div>
      {!asking && <FormError error={setArchived.error} />}
      <ConfirmDialog
        open={asking}
        onOpenChange={setAsking}
        title={t("projectSettings.archiveConfirmTitle", { name })}
        description={t("projectSettings.archiveConfirmDescription")}
        confirmLabel={t("projects.archive")}
        destructive={false}
        pending={setArchived.isPending}
        error={setArchived.error}
        onConfirm={() => setArchived.mutate(true)}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          button.current?.focus();
        }}
      />
    </div>
  );
}
