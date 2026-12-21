import { type Project, unwrap } from "@quirkfish/kiste-api";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ArchiveRestoreIcon, ChevronRightIcon } from "lucide-react";
import { useTranslation } from "react-i18next";
import { ASSETS_KEY, client, PROJECTS_KEY } from "@/api";
import { Crate } from "@/components/crate";
import { FormError } from "@/components/form";
import { Button } from "@/components/ui/button";
import { useCan } from "@/lib/can";

/** One row: crate, name, slug and, for project admins and global admins (ADR 0016), "Restore". */
function ArchivedRow({
  project,
  busy,
  onRestore,
}: {
  project: Project;
  busy: boolean;
  onRestore: () => void;
}) {
  const { t } = useTranslation();
  const mayManage = useCan(project.slug, "manage");
  return (
    <li data-crate={project.color} className="flex min-w-0 items-center gap-2.5 py-1.5">
      <Crate color={project.color} size="sm" />
      <span className="grid min-w-0 flex-1">
        <span className="truncate font-semibold text-sm">{project.name}</span>
        <span className="truncate text-muted-foreground text-xs">{project.slug}</span>
      </span>
      {mayManage && (
        <Button
          variant="outline"
          size="sm"
          disabled={busy}
          aria-label={t("projects.restoreLabel", { name: project.name })}
          onClick={onRestore}
        >
          <ArchiveRestoreIcon />
          {t("projects.restore")}
        </Button>
      )}
    </li>
  );
}

/**
 * "Archived (n)" below the wall (ADR 0029, section 2), collapsed and only with archived projects; replaces the toggle on
 * `/projekte`. Restore brings the project back into the sidebar and the wall.
 */
export function ArchivedProjects({ projects }: { projects: readonly Project[] }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const restore = useMutation({
    mutationFn: async (project: Project) =>
      unwrap(
        await client.api.POST("/projects/{project}/unarchive", {
          params: { path: { project: project.id } },
        }),
      ),
    // The project is back in the list and has counts in the cast again.
    onSuccess: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: PROJECTS_KEY }),
        queryClient.invalidateQueries({ queryKey: [...ASSETS_KEY, "cast"] }),
      ]),
  });
  if (projects.length === 0) return null;
  return (
    <details
      className="group rounded-panel bg-card px-4 py-1 ring-1 ring-border"
      data-slot="archived-projects"
    >
      <summary className="-mx-2 flex min-h-9 cursor-pointer list-none items-center gap-1.5 rounded-row px-2 font-semibold text-muted-foreground text-sm outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring max-lg:min-h-11 [&::-webkit-details-marker]:hidden">
        <ChevronRightIcon
          aria-hidden
          className="size-4 transition-transform duration-120 group-open:rotate-90"
        />
        {t("start.archived.title", { count: projects.length })}
      </summary>
      <FormError error={restore.error} />
      <ul className="grid divide-y pb-2">
        {projects.map((project) => (
          <ArchivedRow
            key={project.id}
            project={project}
            busy={restore.isPending}
            onRestore={() => restore.mutate(project)}
          />
        ))}
      </ul>
    </details>
  );
}
