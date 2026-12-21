import { DESCRIPTION_MAX_LENGTH, NAME_MAX_LENGTH } from "@kiste/core";
import { type Asset, unwrap } from "@quirkfish/kiste-api";
import { useTranslation } from "react-i18next";
import { client } from "@/api";
import { EditableText } from "@/components/asset-detail/editable-text";
import { useAssetUpdate } from "@/components/asset-detail/use-asset-update";
import { useCan } from "@/lib/can";
import { cn } from "@/lib/utils";

/**
 * Name (the page heading) and description of an asset or candidate set, editable in place. Only the changed value goes
 * to the server, the slug stays, so existing links keep working. Afterwards the asset is immediately at its URL
 * (`useAssetUpdate`). Editors and up may change it; everyone else sees just the text.
 */
export function AssetTitle({ asset }: { asset: Asset }) {
  return (
    <div className="grid min-w-0 flex-1 basis-80 gap-1">
      <AssetName asset={asset} />
      <AssetDescription asset={asset} />
    </div>
  );
}

/** Saves a change to the asset; afterwards it is immediately at its URL. */
function usePatch(asset: Asset) {
  const update = useAssetUpdate();
  return async (body: { name: string } | { description: string }) =>
    update(
      unwrap(await client.api.PATCH("/assets/{id}", { params: { path: { id: asset.id } }, body })),
    );
}

/** The name as the page heading, editable in place (editor and up). */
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
      {/* `title`: if the caller truncates the name (asset page header), it is shown in full on hover. */}
      <h1 title={asset.name} className={cn("break-words font-semibold text-2xl", className)}>
        {asset.name}
      </h1>
    </EditableText>
  );
}

/** The description, editable in place (editor and up); without text a quiet hint. */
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
        <p className="text-muted-foreground text-sm italic">{t("assetDetail.noDescription")}</p>
      )}
    </EditableText>
  );
}
