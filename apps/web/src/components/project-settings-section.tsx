import { type Project, unwrap } from "@quirkfish/kiste-api";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ArchiveIcon, ArchiveRestoreIcon } from "lucide-react";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { client, PROJECTS_KEY } from "@/api";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { FormError } from "@/components/form";
import { ProjectDeletePanel } from "@/components/project-delete-panel";
import { ProjectForm } from "@/components/project-form";
import { Button } from "@/components/ui/button";

/**
 * "Project" section of the project settings (ADR 0029, section 2): change name, description (Markdown) and colour, plus
 * archiving with confirmation and restoring, and for an archived project deleting it for good (ADR 0035). The address (`/p/<slug>`) is shown for information only: the web UI never
 * changes the slug (ADR 0016). Rendered only for project admins and global admins; the server answers everyone else
 * with 403.
 */
export function ProjectSettingsSection({ project }: { project: Project }) {
  const { t } = useTranslation();

  return (
    // In the saved project colour (ADR 0029, section 3): "Save" is the project page's primary button.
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
      {project.archivedAt !== null && <ProjectDeletePanel project={project} />}
    </section>
  );
}

/** Archive (with confirmation) or, for an archived project, restore (immediately, it can be undone). */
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
