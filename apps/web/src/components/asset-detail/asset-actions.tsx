import { type Asset, unwrap } from "@kiste/api";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import {
  ArchiveIcon,
  ArchiveRestoreIcon,
  FolderInputIcon,
  Link2Icon,
  UploadIcon,
} from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { assetQuery, client, meQuery, projectsQuery } from "@/api";
import { TrashButton } from "@/components/asset-detail/trash-controls";
import { useAssetUpdate } from "@/components/asset-detail/use-asset-update";
import { FormError, SelectField } from "@/components/form";
import { GuestLinkDialog } from "@/components/guest-links/guest-link-dialog";
import { NeededButton } from "@/components/needed/needed-button";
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
import { can, useCan } from "@/lib/can";

/**
 * Aktionen am Asset: neue Version hochladen, einen Gast-Link anlegen, in ein anderes Projekt verschieben, archivieren
 * bzw. wiederherstellen. Alle brauchen mindestens die Rolle Bearbeiter; ohne sie gibt es die Leiste nicht. Den Gast-Link
 * gibt es nur für Assets (keine Kandidaten-Sets), nicht archiviert und mit einer angezeigten Version (`version`, ihre Nummer).
 */
export function AssetActions({
  asset,
  version,
  onUpload,
}: {
  asset: Asset;
  version?: number;
  onUpload: (files: File[]) => void;
}) {
  const { t } = useTranslation();
  const mayWrite = useCan(asset.projectSlug, "write");
  if (!mayWrite) return null;
  return (
    <div className="flex flex-wrap items-center gap-2">
      <FilePickerButton onFiles={onUpload}>
        <UploadIcon />
        {t("uploads.chooseVersion")}
      </FilePickerButton>
      {asset.kind === "asset" && !asset.archivedAt && version !== undefined && (
        <GuestLinkDialog asset={asset} version={version}>
          <Button variant="outline">
            <Link2Icon />
            {t("guestLinks.open")}
          </Button>
        </GuestLinkDialog>
      )}
      <MoveDialog asset={asset} />
      <ArchiveButton asset={asset} />
    </div>
  );
}

/**
 * Archivieren bzw. wiederherstellen, mit der Meldung daneben, wenn es scheitert; für Assets und Kandidaten-Sets. Nur mit
 * Schreibrecht im Projekt (ab Bearbeiter); sonst nichts.
 */
export function ArchiveButton({ asset }: { asset: Asset }) {
  const { t } = useTranslation();
  const update = useAssetUpdate();
  const archived = asset.archivedAt !== null;
  const mayWrite = useCan(asset.projectSlug, "write");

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

  // Im Papierkorb gibt es nur Zurückholen (`TrashNotice`), kein Wiederherstellen aus dem Archiv.
  if (!mayWrite || asset.deletedAt) return null;
  return (
    <>
      <Button
        variant="outline"
        disabled={setArchived.isPending}
        onClick={() => setArchived.mutate()}
      >
        {archived ? <ArchiveRestoreIcon /> : <ArchiveIcon />}
        {t(archived ? "assetDetail.unarchive" : "assetDetail.archive")}
      </Button>
      <FormError error={setArchived.error} scope="assetDetail" />
      {asset.kind === "asset" && (
        <NeededButton
          project={asset.projectSlug}
          assetId={asset.id}
          name={asset.name}
          purpose={asset.needed?.purpose ?? null}
        />
      )}
      {!asset.needed && <TrashButton asset={asset} />}
    </>
  );
}

/**
 * Dialog zur Wahl des Zielprojekts; danach liegt das Asset unter einer neuen Adresse (der Slug kann sich ändern). Ein
 * Kandidaten-Set öffnet sich danach im Kontaktabzug. Verschieben darf nur der Projekt-Admin der Quelle (und globale
 * Admins); Ziele sind die aktiven anderen Projekte, in denen die Person mindestens Bearbeiter ist.
 */
export function MoveDialog({ asset }: { asset: Asset }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [target, setTarget] = useState<string>();
  const projects = useQuery(projectsQuery);
  const isAdmin = useQuery(meQuery).data?.isAdmin ?? false;
  const mayManage = useCan(asset.projectSlug, "manage");
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const update = useAssetUpdate();
  const targets =
    projects.data?.filter(
      (p) =>
        !p.archivedAt && p.slug !== asset.projectSlug && can({ isAdmin, role: p.role }, "write"),
    ) ?? [];
  // Titel und Erklärung nennen, was wandert: ein Asset mit Versionen oder ein Set mit Kandidaten.
  const texts = asset.kind === "candidate_set" ? "sets.move" : "assetDetail.move";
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
      await (moved.kind === "candidate_set"
        ? navigate({
            to: "/p/$project/sets/$set",
            params: { project: moved.projectSlug, set: moved.slug },
            search: true,
          })
        : navigate({
            to: "/p/$project/a/$asset",
            params: { project: moved.projectSlug, asset: moved.slug },
            search: true,
          }));
      update(moved);
    },
  });

  if (!mayManage) return null;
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
          <DialogTitle>{t(`${texts}.title`)}</DialogTitle>
          <DialogDescription>{t(`${texts}.description`)}</DialogDescription>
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
