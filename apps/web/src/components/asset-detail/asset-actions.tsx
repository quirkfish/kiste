import { type Asset, unwrap } from "@kiste/api";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { ArchiveIcon, ArchiveRestoreIcon, FolderInputIcon, UploadIcon } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { assetQuery, client, projectsQuery } from "@/api";
import { useAssetUpdate } from "@/components/asset-detail/use-asset-update";
import { FormError, SelectField } from "@/components/form";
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
import { FilePickerButton } from "@/components/uploads/file-input";

/** Aktionen am Asset: neue Version hochladen, in ein anderes Projekt verschieben, archivieren bzw. wiederherstellen. */
export function AssetActions({
  asset,
  onUpload,
}: {
  asset: Asset;
  onUpload: (files: File[]) => void;
}) {
  const { t } = useTranslation();
  const update = useAssetUpdate();
  const archived = asset.archivedAt !== null;

  const setArchived = useMutation({
    mutationFn: async () => {
      const params = { params: { path: { id: asset.id } } };
      return unwrap(
        archived
          ? await client.api.POST("/assets/{id}/unarchive", params)
          : await client.api.POST("/assets/{id}/archive", params),
      );
    },
    onSuccess: update,
  });

  return (
    <div className="flex flex-wrap items-center gap-2">
      <FilePickerButton onFiles={onUpload}>
        <UploadIcon />
        {t("uploads.chooseVersion")}
      </FilePickerButton>
      <MoveDialog asset={asset} />
      <Button
        variant="outline"
        disabled={setArchived.isPending}
        onClick={() => setArchived.mutate()}
      >
        {archived ? <ArchiveRestoreIcon /> : <ArchiveIcon />}
        {t(archived ? "assetDetail.unarchive" : "assetDetail.archive")}
      </Button>
      <FormError error={setArchived.error} scope="assetDetail" />
    </div>
  );
}

/** Dialog zur Wahl des Zielprojekts; danach liegt das Asset unter einer neuen Adresse (der Slug kann sich ändern). */
function MoveDialog({ asset }: { asset: Asset }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [target, setTarget] = useState<string>();
  const projects = useQuery(projectsQuery);
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const update = useAssetUpdate();
  const targets = projects.data?.filter((p) => !p.archivedAt && p.slug !== asset.projectSlug) ?? [];
  const selected = target ?? targets[0]?.slug;

  const move = useMutation({
    mutationFn: async (project: string) =>
      unwrap(
        await client.api.POST("/assets/{id}/move", {
          params: { path: { id: asset.id } },
          body: { project },
        }),
      ),
    onSuccess: async (moved) => {
      // Die neue Adresse ist sofort bekannt; die alte würde nur noch mit 404 antworten und wird nicht mehr abgefragt.
      queryClient.setQueryData(assetQuery(moved.projectSlug, moved.slug).queryKey, moved);
      setOpen(false);
      await navigate({
        to: "/p/$project/a/$asset",
        params: { project: moved.projectSlug, asset: moved.slug },
        search: true,
      });
      await update(moved);
    },
  });

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) {
          setTarget(undefined);
          move.reset();
        }
      }}
    >
      <DialogTrigger asChild>
        <Button variant="outline">
          <FolderInputIcon />
          {t("assetDetail.move.open")}
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("assetDetail.move.title")}</DialogTitle>
          <DialogDescription>{t("assetDetail.move.description")}</DialogDescription>
        </DialogHeader>
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (selected) move.mutate(selected);
          }}
        >
          {targets.length > 0 ? (
            <SelectField
              label={t("assetDetail.move.project")}
              value={selected}
              onChange={(e) => setTarget(e.target.value)}
            >
              {targets.map((project) => (
                <option key={project.id} value={project.slug}>
                  {project.name}
                </option>
              ))}
            </SelectField>
          ) : (
            <p className="text-muted-foreground text-sm">{t("assetDetail.move.noTarget")}</p>
          )}
          <FormError error={move.error} scope="assetDetail" />
          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" variant="outline">
                {t("common.cancel")}
              </Button>
            </DialogClose>
            <Button type="submit" disabled={!selected || move.isPending}>
              {t("assetDetail.move.submit")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
