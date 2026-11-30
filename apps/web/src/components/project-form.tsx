import { type Project, unwrap } from "@kiste/api";
import {
  DESCRIPTION_MAX_LENGTH,
  NAME_MAX_LENGTH,
  PROJECT_COLORS,
  type ProjectColor,
  slugify,
} from "@kiste/core";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import { client, PROJECTS_KEY } from "@/api";
import { Field, FormError, TextAreaField } from "@/components/form";
import { ProjectColorPicker } from "@/components/project-color-picker";

const SLUG_PATTERN = "[a-z0-9]+(-[a-z0-9]+)*";

/**
 * Das Formular eines Projekts: Name, Beschreibung und mit `withColor` die Farbe (ADR 0029). Ohne `project` legt es an
 * (`POST /projects`, mit Slug, der dem Namen folgt, bis man ihn von Hand ändert; der Server vergibt die nächste freie
 * Farbe), sonst ändert es (`PATCH /projects/{project}`) und schickt nur, was sich geändert hat, nie den Slug: Er ist die
 * Adresse jedes Assets in Skripten und bei Agenten, die Web-UI ändert ihn nie (ADR 0016). Gemeinsam für den Dialog „Neues Projekt“ und den Abschnitt „Projekt“ der Einstellungen.
 * `actions` sind die Schaltflächen am Ende (`pending`, solange gespeichert wird; `saved`, nachdem gespeichert ist, bis
 * zur nächsten Eingabe); `onSaved` (optional) bekommt das gespeicherte Projekt, nachdem die Projekt-Abfragen neu geladen sind.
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
  // Beim Anlegen folgt der Slug dem Namen, bis er von Hand geändert wird.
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

  // Eine neue Eingabe nimmt „Gespeichert“ und den letzten Fehler zurück.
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
          {/* Sichtbar beschriftet; den Namen bekommt die Radiogruppe selbst (`label`), sonst läse ein Screenreader ihn doppelt. */}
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
