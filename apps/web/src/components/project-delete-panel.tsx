import { type components, type Project, unwrap } from "@quirkfish/kiste-api";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { Trash2Icon, TriangleAlertIcon } from "lucide-react";
import { type ComponentProps, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ASSETS_KEY, client, PROJECTS_KEY } from "@/api";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { FormError } from "@/components/form";
import { LoadingState } from "@/components/states";
import { Button } from "@/components/ui/button";
import { formatBytes } from "@/lib/format";

/**
 * "Delete project" in the settings of an archived project (ADR 0035): a danger action for project admins and global
 * admins. Opens the same confirmation as the archived list; afterwards the start page.
 */
export function ProjectDeletePanel({ project }: { project: Project }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const button = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  return (
    <div
      className="mt-2 grid gap-2 rounded-row border border-destructive/50 p-4"
      data-slot="project-delete"
    >
      <h3 className="font-semibold">{t("projectSettings.delete.title")}</h3>
      <p className="text-muted-foreground text-sm">{t("projectSettings.delete.hint")}</p>
      <div>
        <Button ref={button} type="button" variant="destructive" onClick={() => setOpen(true)}>
          <Trash2Icon />
          {t("projectSettings.delete.open")}
        </Button>
      </div>
      <ProjectDeleteDialog
        project={project}
        open={open}
        onOpenChange={setOpen}
        onDeleted={() => navigate({ to: "/" })}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          button.current?.focus();
        }}
      />
    </div>
  );
}

/**
 * The confirmation before deleting an archived project for good (ADR 0035, amendment): a plain "Are you sure?" with a
 * short summary of what goes along (preview from the server, loaded when the dialog opens) and warnings for assets in
 * game or needed. Archiving first is the safety step, so nothing has to be typed; the request still names the slug.
 * `onDeleted` runs before the project lists are refetched (the settings page leaves for the start page).
 */
export function ProjectDeleteDialog({
  project,
  open,
  onOpenChange,
  onDeleted,
  onCloseAutoFocus,
}: {
  project: Project;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onDeleted?: () => unknown;
  onCloseAutoFocus?: ComponentProps<typeof ConfirmDialog>["onCloseAutoFocus"];
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const preview = useQuery({
    queryKey: [...PROJECTS_KEY, "deletion-preview", project.id],
    queryFn: async () =>
      unwrap(
        await client.api.GET("/projects/{project}/deletion-preview", {
          params: { path: { project: project.id } },
        }),
      ),
    enabled: open,
    staleTime: 0,
  });
  const remove = useMutation({
    mutationFn: async () =>
      unwrap(
        await client.api.DELETE("/projects/{project}", {
          params: { path: { project: project.id } },
          body: { confirm: project.slug },
        }),
      ),
    onSuccess: async () => {
      onOpenChange(false);
      await onDeleted?.();
      queryClient.removeQueries({ queryKey: [...PROJECTS_KEY, "detail", project.slug] });
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: PROJECTS_KEY }),
        queryClient.invalidateQueries({ queryKey: ASSETS_KEY }),
      ]);
    },
  });
  return (
    <ConfirmDialog
      open={open}
      onOpenChange={(next) => {
        if (!next) remove.reset();
        onOpenChange(next);
      }}
      title={t("projectSettings.delete.confirmTitle", { name: project.name })}
      description={t("projectSettings.delete.confirmDescription")}
      confirmLabel={t("projectSettings.delete.submit")}
      pending={remove.isPending || (open && preview.isPending)}
      error={remove.error}
      errorScope="projectSettings.delete"
      onConfirm={() => remove.mutate()}
      onCloseAutoFocus={onCloseAutoFocus}
    >
      {preview.isPending && <LoadingState rows={1} />}
      <FormError error={preview.error} />
      {preview.data && <Summary preview={preview.data} />}
    </ConfirmDialog>
  );
}

type Preview = components["schemas"]["ProjectDeletionPreview"];

/** One line of counts (zeros left out, assets always) and the in-game and needed warnings. */
function Summary({ preview: p }: { preview: Preview }) {
  const { t, i18n } = useTranslation();
  const n = (count: number) => new Intl.NumberFormat(i18n.language).format(count);
  const key = "projectSettings.delete.count";
  const items = [
    t(`${key}.assets`, { count: p.assets, n: n(p.assets) }),
    p.candidateSets > 0 &&
      t(`${key}.candidateSets`, { count: p.candidateSets, n: n(p.candidateSets) }),
    p.versions > 0 && t(`${key}.versions`, { count: p.versions, n: n(p.versions) }),
    p.comments > 0 && t(`${key}.comments`, { count: p.comments, n: n(p.comments) }),
    p.guestLinks > 0 && t(`${key}.guestLinks`, { count: p.guestLinks, n: n(p.guestLinks) }),
    p.members > 0 && t(`${key}.members`, { count: p.members, n: n(p.members) }),
    p.files > 0 &&
      t(`${key}.files`, {
        count: p.files,
        n: n(p.files),
        size: formatBytes(p.bytes, i18n.language),
      }),
  ].filter((item): item is string => typeof item === "string");
  return (
    <div className="grid gap-2">
      <p className="text-sm" data-slot="deletion-counts">
        {items.join(" · ")}
      </p>
      {p.inGame.count > 0 && (
        <Warning
          text={t("projectSettings.delete.inGame", { count: p.inGame.count })}
          names={p.inGame.assets.map((a) => a.name)}
          more={p.inGame.count - p.inGame.assets.length}
        />
      )}
      {p.needed.count > 0 && (
        <Warning
          text={t("projectSettings.delete.needed", { count: p.needed.count })}
          names={p.needed.assets.map((a) => `${a.name} (${a.purpose})`)}
          more={p.needed.count - p.needed.assets.length}
        />
      )}
    </div>
  );
}

function Warning({ text, names, more }: { text: string; names: string[]; more: number }) {
  const { t } = useTranslation();
  return (
    <div
      role="alert"
      className="flex gap-2 rounded-row border border-destructive/50 bg-destructive/5 p-3 text-sm"
    >
      <TriangleAlertIcon aria-hidden className="mt-0.5 size-4 shrink-0 text-destructive" />
      <div className="grid gap-1">
        <p className="font-medium">{text}</p>
        <p className="text-muted-foreground">
          {names.join(", ")}
          {more > 0 && ` ${t("projectSettings.delete.more", { count: more })}`}
        </p>
      </div>
    </div>
  );
}
