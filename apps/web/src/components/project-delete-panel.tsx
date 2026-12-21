import { type Project, unwrap } from "@quirkfish/kiste-api";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { Trash2Icon, TriangleAlertIcon } from "lucide-react";
import { useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ASSETS_KEY, client, PROJECTS_KEY } from "@/api";
import { FormError } from "@/components/form";
import { LoadingState } from "@/components/states";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { formatBytes } from "@/lib/format";

/**
 * "Delete project" in the settings of an archived project (ADR 0035): a danger action for project admins and global
 * admins. The dialog shows what goes with the project (preview from the server), warns about assets in game or needed,
 * and deletes only after the slug was typed; afterwards the start page.
 */
export function ProjectDeletePanel({ project }: { project: Project }) {
  const { t } = useTranslation();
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
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            button.current?.focus();
          }}
        >
          {open && <DeleteDialogBody project={project} />}
        </DialogContent>
      </Dialog>
    </div>
  );
}

function DeleteDialogBody({ project }: { project: Project }) {
  const { t, i18n } = useTranslation();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const inputId = useId();
  const [typed, setTyped] = useState("");
  const preview = useQuery({
    queryKey: [...PROJECTS_KEY, "deletion-preview", project.id],
    queryFn: async () =>
      unwrap(
        await client.api.GET("/projects/{project}/deletion-preview", {
          params: { path: { project: project.id } },
        }),
      ),
    staleTime: 0,
  });
  const remove = useMutation({
    mutationFn: async () =>
      unwrap(
        await client.api.DELETE("/projects/{project}", {
          params: { path: { project: project.id } },
          body: { confirm: typed.trim() },
        }),
      ),
    onSuccess: async () => {
      await navigate({ to: "/" });
      queryClient.removeQueries({ queryKey: [...PROJECTS_KEY, "detail", project.slug] });
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: PROJECTS_KEY }),
        queryClient.invalidateQueries({ queryKey: ASSETS_KEY }),
      ]);
    },
  });
  const matches = typed.trim() === project.slug;
  const p = preview.data;
  const number = (n: number) => new Intl.NumberFormat(i18n.language).format(n);
  const items = p && [
    t("projectSettings.delete.count.assets", { count: p.assets, n: number(p.assets) }),
    t("projectSettings.delete.count.candidateSets", {
      count: p.candidateSets,
      n: number(p.candidateSets),
    }),
    t("projectSettings.delete.count.versions", { count: p.versions, n: number(p.versions) }),
    t("projectSettings.delete.count.comments", { count: p.comments, n: number(p.comments) }),
    t("projectSettings.delete.count.guestLinks", { count: p.guestLinks, n: number(p.guestLinks) }),
    t("projectSettings.delete.count.members", { count: p.members, n: number(p.members) }),
    t("projectSettings.delete.count.files", {
      count: p.files,
      n: number(p.files),
      size: formatBytes(p.bytes, i18n.language),
    }),
  ];

  return (
    <form
      className="grid gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (matches && !remove.isPending) remove.mutate();
      }}
    >
      <DialogHeader>
        <DialogTitle>
          {t("projectSettings.delete.confirmTitle", { name: project.name })}
        </DialogTitle>
        <DialogDescription>{t("projectSettings.delete.confirmDescription")}</DialogDescription>
      </DialogHeader>
      {preview.isPending && <LoadingState rows={2} />}
      <FormError error={preview.error} />
      {p && items && (
        <>
          <ul className="grid list-disc gap-0.5 pl-5 text-sm" data-slot="deletion-counts">
            {items.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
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
        </>
      )}
      <div className="grid gap-1.5">
        <Label htmlFor={inputId}>
          {t("projectSettings.delete.typeSlug", { slug: project.slug })}
        </Label>
        <Input
          id={inputId}
          value={typed}
          autoComplete="off"
          spellCheck={false}
          onChange={(event) => setTyped(event.target.value)}
        />
      </div>
      <FormError error={remove.error} scope="projectSettings.delete" />
      <DialogFooter>
        <DialogClose asChild>
          <Button type="button" variant="outline">
            {t("common.cancel")}
          </Button>
        </DialogClose>
        <Button type="submit" variant="destructive" disabled={!matches || remove.isPending}>
          {t("projectSettings.delete.submit")}
        </Button>
      </DialogFooter>
    </form>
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
