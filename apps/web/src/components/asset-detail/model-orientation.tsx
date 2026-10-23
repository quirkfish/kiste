// Ausrichtung und Einheit eines OBJ/STL (`metadata.model`, #286) im 3D-Viewer: Hinweis, wenn sie fehlen, und Nachtragen.
// Wie `SpriteEditProvider` ein Kontext: Die Detailseite und die Einzelansicht eines Kandidaten stellen ihn, der lazy
// geladene 3D-Viewer liest ihn. Ohne Provider (Gastseite, Vergleich, Finale, Vorschau) gibt es kein Nachtragen; die
// gespeicherte Angabe gilt trotzdem.
import type { Asset, Version } from "@kiste/api";
import { unwrap } from "@kiste/api";
import { MODEL_UNITS, MODEL_UP_AXES, type ModelOrientation } from "@kiste/core/model-orientation";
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
  /** Darf speichern (Rolle Bearbeiter); ohne lässt sich eine Angabe nur ausprobieren. */
  canSave: boolean;
  /** Setzt Ausrichtung und Einheit der gezeigten Version bzw. des gezeigten Kandidaten. */
  save: (orientation: Required<ModelOrientation>) => Promise<Version>;
};

const Editing = createContext<OrientationEditing | null>(null);

/** Was der Viewer nachtragen darf; `null` ohne Provider. */
export const useOrientationEdit = () => use(Editing);

/**
 * Stellt das Nachtragen für die gezeigte Version (`shown`) bereit. Gespeichert wird über `PATCH /assets/{id}/versions/{n}`
 * mit `model` (die übrigen Metadaten bleiben); die Antwort landet sofort in den Caches.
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
 * „Ausrichtung und Einheit“: Oben-Achse und Einheit wählen; das Modell darüber dreht und skaliert sich sofort mit
 * (`onDraft`). Speichern schreibt `metadata.model` (Rolle Bearbeiter); ohne Recht lässt es sich nur ausprobieren.
 */
export function OrientationForm({
  draft,
  onDraft,
  onDone,
  onCancel,
}: {
  draft: Required<ModelOrientation>;
  onDraft: (draft: Required<ModelOrientation>) => void;
  /** Nach dem Speichern: die gespeicherte Angabe. */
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
