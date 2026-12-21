import {
  DESCRIPTION_MAX_LENGTH,
  NAME_MAX_LENGTH,
  PROJECT_COLORS,
  type ProjectColor,
  slugify,
} from "@kiste/core";
import { type Project, unwrap } from "@quirkfish/kiste-api";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import { client, PROJECTS_KEY } from "@/api";
import { Field, FormError, TextAreaField } from "@/components/form";
import { ProjectColorPicker } from "@/components/project-color-picker";

const SLUG_PATTERN = "[a-z0-9]+(-[a-z0-9]+)*";

/**
 * A project's form: name, description and, with `withColor`, the colour (ADR 0029). Without `project` it creates
 * (`POST /projects`, with a slug that follows the name until edited by hand; the server assigns the next free colour),
 * otherwise it updates (`PATCH /projects/{project}`) and sends only what changed, never the slug: it is every asset's
 * address in scripts and for agents, so the web UI never changes it (ADR 0016). Shared by the "New project" dialog and
 * the "Project" settings section. `actions` are the buttons at the end (`pending` while saving; `saved` after saving
 * until the next input); `onSaved` (optional) receives the saved project after the project queries have reloaded.
 */
export function ProjectForm({
  project,
  withColor = false,
  onSaved,
  actions,
}: {
  project?: Project;
  withColor?: boolean;
  onSaved?: (saved: Project) => void;
  actions: (pending: boolean, saved: boolean) => ReactNode;
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [name, setName] = useState(project?.name ?? "");
  const [description, setDescription] = useState(project?.description ?? "");
  const [color, setColor] = useState<ProjectColor>(project?.color ?? PROJECT_COLORS[0]);
  // When creating, the slug follows the name until edited by hand.
  const [slugEdit, setSlugEdit] = useState<string>();
  const slug = slugEdit ?? (name.trim() ? slugify(name) : "");

  const save = useMutation({
    mutationFn: async () => {
      if (!project) {
        return unwrap(await client.api.POST("/projects", { body: { name, slug, description } }));
      }
      const body = {
        ...(name !== project.name && { name }),
        ...(description !== project.description && { description }),
        ...(withColor && color !== project.color && { color }),
      };
      return unwrap(
        await client.api.PATCH("/projects/{project}", {
          params: { path: { project: project.id } },
          body,
        }),
      );
    },
    onSuccess: async (saved) => {
      await queryClient.invalidateQueries({ queryKey: PROJECTS_KEY });
      onSaved?.(saved);
    },
  });

  // A new input clears "Saved" and the last error.
  const edit =
    <T,>(set: (value: T) => void) =>
    (value: T) => {
      if (save.isSuccess || save.isError) save.reset();
      set(value);
    };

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
        onChange={(e) => edit(setName)(e.target.value)}
        maxLength={NAME_MAX_LENGTH}
        required
      />
      {!project && (
        <Field
          label={t("projects.slug")}
          hint={t("projects.slugHint")}
          value={slug}
          onChange={(e) => edit(setSlugEdit)(e.target.value)}
          pattern={SLUG_PATTERN}
          maxLength={64}
          autoCapitalize="none"
          spellCheck={false}
          required
        />
      )}
      <TextAreaField
        label={t("projects.description")}
        hint={t("projects.descriptionHint")}
        value={description}
        onChange={(e) => edit(setDescription)(e.target.value)}
        maxLength={DESCRIPTION_MAX_LENGTH}
        rows={3}
      />
      {withColor && (
        <div className="grid gap-1.5">
          {/* Visibly labelled; the radio group gets its name itself (`label`), otherwise a screen reader would read it twice. */}
          <p aria-hidden className="font-medium text-sm">
            {t("projects.color")}
          </p>
          <ProjectColorPicker label={t("projects.color")} value={color} onChange={edit(setColor)} />
        </div>
      )}
      <FormError error={save.error} scope="projects" />
      {actions(save.isPending, save.isSuccess)}
    </form>
  );
}
