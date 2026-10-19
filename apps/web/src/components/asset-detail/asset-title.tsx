import { type Asset, unwrap } from "@kiste/api";
import { DESCRIPTION_MAX_LENGTH, NAME_MAX_LENGTH } from "@kiste/core";
import { useTranslation } from "react-i18next";
import { client } from "@/api";
import { EditableText } from "@/components/asset-detail/editable-text";
import { useAssetUpdate } from "@/components/asset-detail/use-asset-update";

/**
 * Name (die Überschrift der Seite) und Beschreibung eines Assets oder Kandidaten-Sets, an Ort und Stelle bearbeitbar.
 * Nur der geänderte Wert geht an den Server, der Slug bleibt: So halten bestehende Links. Danach steht das Asset sofort
 * unter seiner Adresse (`useAssetUpdate`).
 */
export function AssetTitle({ asset }: { asset: Asset }) {
  const { t } = useTranslation();
  const update = useAssetUpdate();
  const patch = async (body: { name: string } | { description: string }) =>
    update(
      unwrap(await client.api.PATCH("/assets/{id}", { params: { path: { id: asset.id } }, body })),
    );

  return (
    <div className="grid min-w-0 flex-1 basis-80 gap-1">
      <EditableText
        value={asset.name}
        label={t("assetDetail.name")}
        editLabel={t("assetDetail.editName")}
        maxLength={NAME_MAX_LENGTH}
        required
        onSave={(name) => patch({ name })}
      >
        <h1 className="break-words font-semibold text-2xl">{asset.name}</h1>
      </EditableText>
      <EditableText
        value={asset.description}
        label={t("assetDetail.description")}
        editLabel={t("assetDetail.editDescription")}
        multiline
        maxLength={DESCRIPTION_MAX_LENGTH}
        onSave={(description) => patch({ description })}
      >
        {asset.description ? (
          <p className="max-w-prose whitespace-pre-line break-words text-muted-foreground">
            {asset.description}
          </p>
        ) : (
          <p className="text-muted-foreground/70 text-sm italic">
            {t("assetDetail.noDescription")}
          </p>
        )}
      </EditableText>
    </div>
  );
}
