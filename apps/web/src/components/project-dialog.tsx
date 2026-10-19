import { type Project, unwrap } from "@kiste/api";
import { DESCRIPTION_MAX_LENGTH, NAME_MAX_LENGTH, slugify } from "@kiste/core";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import { client, PROJECTS_KEY } from "@/api";
import { Field, FormError, TextAreaField } from "@/components/form";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";

const SLUG_PATTERN = "[a-z0-9]+(-[a-z0-9]+)*";

/**
 * Dialog zum Anlegen (ohne `project`) oder Bearbeiten eines Projekts; `children` ist der Auslöser.
 * Beim Schließen verschwindet das Formular samt Eingaben und Fehlern, beim Öffnen beginnt es neu.
 */
export function ProjectDialog({ project, children }: { project?: Project; children: ReactNode }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>{children}</DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{project ? t("projects.editTitle") : t("projects.new")}</DialogTitle>
          <DialogDescription>
            {project
              ? t("projects.editDescription", { slug: project.slug })
              : t("projects.newDescription")}
          </DialogDescription>
        </DialogHeader>
        <ProjectForm project={project} onSaved={() => setOpen(false)} />
      </DialogContent>
    </Dialog>
  );
}

function ProjectForm({ project, onSaved }: { project?: Project; onSaved: () => void }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [name, setName] = useState(project?.name ?? "");
  const [description, setDescription] = useState(project?.description ?? "");
  // Der Slug folgt dem Namen, bis er von Hand geändert wird. Beim Umbenennen bleibt er, damit Links halten.
  const [slugEdit, setSlugEdit] = useState<string>();
  const slug = slugEdit ?? (name.trim() ? slugify(name) : "");

  const save = useMutation({
    mutationFn: async () =>
      project
        ? unwrap(
            await client.api.PATCH("/projects/{project}", {
              params: { path: { project: project.id } },
              body: { name, description },
            }),
          )
        : unwrap(await client.api.POST("/projects", { body: { name, slug, description } })),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: PROJECTS_KEY });
      onSaved();
    },
  });

  return (
    <form
      className="grid gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate();
      }}
    >
      <Field
        label={t("projects.name")}
        value={name}
        onChange={(e) => setName(e.target.value)}
        maxLength={NAME_MAX_LENGTH}
        required
      />
      {!project && (
        <Field
          label={t("projects.slug")}
          hint={t("projects.slugHint")}
          value={slug}
          onChange={(e) => setSlugEdit(e.target.value)}
          pattern={SLUG_PATTERN}
          maxLength={64}
          autoCapitalize="none"
          spellCheck={false}
          required
        />
      )}
      <TextAreaField
        label={t("projects.description")}
        value={description}
        onChange={(e) => setDescription(e.target.value)}
        maxLength={DESCRIPTION_MAX_LENGTH}
        rows={3}
      />
      <FormError error={save.error} scope="projects" />
      <DialogFooter>
        <DialogClose asChild>
          <Button type="button" variant="outline">
            {t("common.cancel")}
          </Button>
        </DialogClose>
        <Button type="submit" disabled={save.isPending}>
          {t("common.save")}
        </Button>
      </DialogFooter>
    </form>
  );
}
