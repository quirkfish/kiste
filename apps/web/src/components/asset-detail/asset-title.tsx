import { type Asset, unwrap } from "@kiste/api";
import { DESCRIPTION_MAX_LENGTH, NAME_MAX_LENGTH } from "@kiste/core";
import { useTranslation } from "react-i18next";
import { client } from "@/api";
import { EditableText } from "@/components/asset-detail/editable-text";
import { useAssetUpdate } from "@/components/asset-detail/use-asset-update";
import { useCan } from "@/lib/can";
import { cn } from "@/lib/utils";

/**
 * Name (die Überschrift der Seite) und Beschreibung eines Assets oder Kandidaten-Sets, an Ort und Stelle bearbeitbar.
 * Nur der geänderte Wert geht an den Server, der Slug bleibt: So halten bestehende Links. Danach steht das Asset sofort
 * unter seiner Adresse (`useAssetUpdate`). Ändern dürfen Bearbeiter und mehr; alle anderen sehen nur den Text.
 */
export function AssetTitle({ asset }: { asset: Asset }) {
  return (
    <div className="grid min-w-0 flex-1 basis-80 gap-1">
      <AssetName asset={asset} />
      <AssetDescription asset={asset} />
    </div>
  );
}

/** Speichert eine Änderung am Asset; danach steht es sofort unter seiner Adresse. */
function usePatch(asset: Asset) {
  const update = useAssetUpdate();
  return async (body: { name: string } | { description: string }) =>
    update(
      unwrap(await client.api.PATCH("/assets/{id}", { params: { path: { id: asset.id } }, body })),
    );
}

/** Der Name als Überschrift der Seite, an Ort und Stelle bearbeitbar (ab Bearbeiter). */
export function AssetName({ asset, className }: { asset: Asset; className?: string }) {
  const { t } = useTranslation();
  const patch = usePatch(asset);
  const editable = useCan(asset.projectSlug, "write");
  return (
    <EditableText
      value={asset.name}
      label={t("assetDetail.name")}
      editLabel={t("assetDetail.editName")}
      maxLength={NAME_MAX_LENGTH}
      required
      editable={editable}
      onSave={(name) => patch({ name })}
    >
      {/* `title`: Kürzt der Aufrufer den Namen (Kopf der Asset-Seite), steht er beim Zeigen ganz da. */}
      <h1 title={asset.name} className={cn("break-words font-semibold text-2xl", className)}>
        {asset.name}
      </h1>
    </EditableText>
  );
}

/** Die Beschreibung, an Ort und Stelle bearbeitbar (ab Bearbeiter); ohne Text ein leiser Hinweis. */
export function AssetDescription({ asset }: { asset: Asset }) {
  const { t } = useTranslation();
  const patch = usePatch(asset);
  const editable = useCan(asset.projectSlug, "write");
  return (
    <EditableText
      value={asset.description}
      label={t("assetDetail.description")}
      editLabel={t("assetDetail.editDescription")}
      multiline
      editable={editable}
      maxLength={DESCRIPTION_MAX_LENGTH}
      onSave={(description) => patch({ description })}
    >
      {asset.description ? (
        <p className="max-w-prose whitespace-pre-line break-words text-muted-foreground">
          {asset.description}
        </p>
      ) : (
        <p className="text-muted-foreground/70 text-sm italic">{t("assetDetail.noDescription")}</p>
      )}
    </EditableText>
  );
}
