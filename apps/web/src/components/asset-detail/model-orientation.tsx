// Orientation and unit of an OBJ/STL (`metadata.model`) in the 3D viewer: a hint when they are missing, and setting
// them. A context, like `SpriteEditProvider`: the detail page and a candidate's single view provide it, the lazily
// loaded 3D viewer reads it. Without a provider (guest page, comparison, preview) they cannot be set; a stored value
// still applies.

import { MODEL_UNITS, MODEL_UP_AXES, type ModelOrientation } from "@kiste/core/model-orientation";
import type { Asset, Version } from "@quirkfish/kiste-api";
import { unwrap } from "@quirkfish/kiste-api";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { createContext, type ReactNode, use } from "react";
import { useTranslation } from "react-i18next";
import { client } from "@/api";
import { applyVersions } from "@/components/asset-detail/version-cache";
import { ToolButton } from "@/components/asset-detail/viewer-ui";
import { FormError } from "@/components/form";
import { Button } from "@/components/ui/button";
import { useCan } from "@/lib/can";

export type OrientationEditing = {
  /** May save (editor role); without it a value can only be tried out. */
  canSave: boolean;
  /** Sets orientation and unit of the shown version or candidate. */
  save: (orientation: Required<ModelOrientation>) => Promise<Version>;
};

const Editing = createContext<OrientationEditing | null>(null);

/** What the viewer may set; `null` without a provider. */
export const useOrientationEdit = () => use(Editing);

/**
 * Provides setting orientation and unit for the shown version (`shown`). Saved via `PATCH /assets/{id}/versions/{n}`
 * with `model` (the other metadata stays); the response goes into the caches immediately.
 */
export function OrientationEditProvider({
  asset,
  shown,
  children,
}: {
  asset: Asset;
  shown: { number: number } | undefined;
  children: ReactNode;
}) {
  const queryClient = useQueryClient();
  const canSave = useCan(asset.projectSlug, "write");
  const value: OrientationEditing | null = shown
    ? {
        canSave,
        save: async (model) => {
          const version = unwrap(
            await client.api.PATCH("/assets/{id}/versions/{n}", {
              params: { path: { id: asset.id, n: shown.number } },
              body: { model },
            }),
          );
          applyVersions(queryClient, asset.id, [version]);
          return version;
        },
      }
    : null;
  return <Editing value={value}>{children}</Editing>;
}

/**
 * "Orientation and unit": choose up axis and unit; the model above rotates and scales along immediately (`onDraft`).
 * Saving writes `metadata.model` (editor role); without the right it can only be tried out.
 */
export function OrientationForm({
  draft,
  onDraft,
  onDone,
  onCancel,
}: {
  draft: Required<ModelOrientation>;
  onDraft: (draft: Required<ModelOrientation>) => void;
  /** After saving: the stored value. */
  onDone: (saved: Required<ModelOrientation>) => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  const editing = useOrientationEdit();
  const mayEdit = !!editing?.canSave;
  const save = useMutation({
    mutationFn: async (value: Required<ModelOrientation>) => {
      await editing?.save(value);
      return value;
    },
    onSuccess: onDone,
  });

  return (
    <form
      aria-label={t("viewer.model.orientation.title")}
      className="grid gap-3 rounded-lg border p-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (mayEdit) save.mutate(draft);
      }}
    >
      <p className="text-muted-foreground text-sm">{t("viewer.model.orientation.hint")}</p>
      <div className="flex flex-wrap gap-x-6 gap-y-3">
        <fieldset className="flex items-center gap-1">
          <legend className="float-left mr-2 text-sm">{t("viewer.model.orientation.up")}</legend>
          {MODEL_UP_AXES.map((up) => (
            <ToolButton
              key={up}
              size="sm"
              label={up.toUpperCase()}
              pressed={draft.up === up}
              onClick={() => onDraft({ ...draft, up })}
            >
              {up.toUpperCase()}
            </ToolButton>
          ))}
        </fieldset>
        <fieldset className="flex items-center gap-1">
          <legend className="float-left mr-2 text-sm">{t("viewer.model.orientation.unit")}</legend>
          {MODEL_UNITS.map((unit) => (
            <ToolButton
              key={unit}
              size="sm"
              label={t(`viewer.model.orientation.units.${unit}`)}
              pressed={draft.unit === unit}
              onClick={() => onDraft({ ...draft, unit })}
            >
              {t(`viewer.model.orientation.units.${unit}`)}
            </ToolButton>
          ))}
        </fieldset>
      </div>
      {!mayEdit && (
        <p className="text-muted-foreground text-sm">{t("viewer.model.orientation.tryOnly")}</p>
      )}
      <FormError error={save.error} />
      <div className="flex flex-wrap gap-2">
        {mayEdit && (
          <Button type="submit" disabled={save.isPending}>
            {t("viewer.model.orientation.save")}
          </Button>
        )}
        <Button type="button" variant="ghost" onClick={onCancel} disabled={save.isPending}>
          {t("common.cancel")}
        </Button>
      </div>
      {save.isPending && (
        <p role="status" className="text-muted-foreground text-sm">
          {t("viewer.model.orientation.saving")}
        </p>
      )}
    </form>
  );
}
