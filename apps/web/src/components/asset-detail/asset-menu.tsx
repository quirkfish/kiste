import type { Asset } from "@kiste/api";
import {
  ArchiveIcon,
  ArchiveRestoreIcon,
  BookmarkIcon,
  EllipsisIcon,
  FolderInputIcon,
  Link2Icon,
  Trash2Icon,
  UploadIcon,
} from "lucide-react";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { MoveDialog, useArchive } from "@/components/asset-detail/asset-actions";
import { useTrash } from "@/components/asset-detail/trash-controls";
import { FormError } from "@/components/form";
import { GuestLinkDialog } from "@/components/guest-links/guest-link-dialog";
import { NeededButton } from "@/components/needed/needed-button";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useCan } from "@/lib/can";

/** Die Dialoge, die ein Eintrag des Menüs öffnet. */
type MenuDialog = "guest" | "move" | "needed";

/**
 * Das Menü „…“ im Kopf der Asset-Seite (ADR 0029): die seltenen Aktionen am Asset, Neue Version, Gast-Link, Verschieben,
 * Gebraucht für …, Archivieren bzw. Wiederherstellen und In den Papierkorb. Jeder Eintrag heißt wie der Knopf, der früher
 * im Kopf stand; was die Rolle nicht erlaubt, fehlt, und ohne einen Eintrag fehlt das Menü. Die Dialoge sind dieselben
 * wie vorher, nur ihr Auslöser ist der Eintrag. Ein Dialog öffnet erst, wenn das Menü zu ist und den Fokus an seinen Knopf
 * zurückgegeben hat: Dorthin kehrt er nach dem Dialog zurück. `version` ist die angezeigte Version (Vorbelegung des
 * Gast-Links), `onUpload` bekommt die Datei für die neue Version; ohne `onUpload` fehlt „Neue Version“ (die Seite eines
 * Sets nutzt dasselbe Menü: Verschieben, Archivieren, Papierkorb).
 */
export function AssetMenu({
  asset,
  version,
  onUpload,
}: {
  asset: Asset;
  version?: number;
  onUpload?: (files: File[]) => void;
}) {
  const { t } = useTranslation();
  const mayWrite = useCan(asset.projectSlug, "write");
  const mayManage = useCan(asset.projectSlug, "manage");
  const archive = useArchive(asset);
  const trash = useTrash(asset);
  const file = useRef<HTMLInputElement>(null);
  const pending = useRef<MenuDialog | null>(null);
  const [dialog, setDialog] = useState<MenuDialog | null>(null);
  const more = useRef<HTMLButtonElement>(null);
  const dialogProps = (which: MenuDialog) => ({
    open: dialog === which,
    onOpenChange: (open: boolean) => {
      setDialog(open ? which : null);
      // Ein Dialog ohne eigenen Auslöser gäbe den Fokus an niemanden zurück: Er geht an „…“, sobald der Dialog ihn
      // nicht mehr hält (die Falle gilt bis zum nächsten Rendern).
      if (!open) setTimeout(() => more.current?.focus());
    },
  });

  if (!mayWrite) return null;
  const archived = asset.archivedAt !== null;
  const trashed = asset.deletedAt !== null;
  const isAsset = asset.kind === "asset";
  const guestLink = isAsset && !archived && version !== undefined;
  const open = (which: MenuDialog) => () => {
    pending.current = which;
  };

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button ref={more} variant="outline" size="icon" aria-label={t("assetPage.more")}>
            <EllipsisIcon />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="end"
          className="w-auto"
          onCloseAutoFocus={() => {
            // Erst jetzt den Dialog: Der Fokus ist wieder am Knopf und kehrt nach dem Dialog dorthin zurück.
            if (pending.current) setDialog(pending.current);
            pending.current = null;
          }}
        >
          {onUpload && (
            <DropdownMenuItem onSelect={() => file.current?.click()}>
              <UploadIcon />
              {t("uploads.chooseVersion")}
            </DropdownMenuItem>
          )}
          {guestLink && (
            <DropdownMenuItem onSelect={open("guest")}>
              <Link2Icon />
              {t("guestLinks.open")}
            </DropdownMenuItem>
          )}
          {mayManage && (
            <DropdownMenuItem onSelect={open("move")}>
              <FolderInputIcon />
              {t("assetDetail.move.open")}
            </DropdownMenuItem>
          )}
          {/* Im Papierkorb gibt es nur Zurückholen (`TrashNotice`): kein Archiv, kein Zweck, kein zweites Wegwerfen. */}
          {!trashed && isAsset && (
            <DropdownMenuItem onSelect={open("needed")}>
              <BookmarkIcon />
              {t(asset.needed ? "needed.change" : "needed.open")}
            </DropdownMenuItem>
          )}
          {!trashed && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem disabled={archive.isPending} onSelect={() => archive.mutate()}>
                {archived ? <ArchiveRestoreIcon /> : <ArchiveIcon />}
                {t(archived ? "assetDetail.unarchive" : "assetDetail.archive")}
              </DropdownMenuItem>
              {/* Ein gebrauchtes Asset lässt sich nicht wegwerfen (ADR 0028). */}
              {!asset.needed && (
                <DropdownMenuItem
                  variant="destructive"
                  disabled={trash.isPending}
                  onSelect={() => trash.mutate()}
                >
                  <Trash2Icon />
                  {t("trash.move")}
                </DropdownMenuItem>
              )}
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      {onUpload && (
        <input
          ref={file}
          type="file"
          hidden
          onChange={(event) => {
            // Die Liste vor dem Zurücksetzen kopieren; erst das Zurücksetzen lässt dieselbe Datei erneut wählen.
            const files = Array.from(event.target.files ?? []);
            event.target.value = "";
            if (files.length > 0) onUpload(files);
          }}
        />
      )}
      {guestLink && version !== undefined && (
        <GuestLinkDialog asset={asset} version={version} {...dialogProps("guest")} />
      )}
      <MoveDialog asset={asset} {...dialogProps("move")} />
      {isAsset && (
        <NeededButton
          project={asset.projectSlug}
          assetId={asset.id}
          name={asset.name}
          purpose={asset.needed?.purpose ?? null}
          {...dialogProps("needed")}
        />
      )}
      <MenuErrors errors={[archive.error, trash.error]} />
    </>
  );
}

/** Was beim Archivieren oder Wegwerfen schiefging, unter dem Kopf; die Meldungen sagen selbst, worum es ging. */
function MenuErrors({ errors }: { errors: (Error | null)[] }) {
  const [archive, trash] = errors;
  if (!archive && !trash) return null;
  return (
    <div className="basis-full">
      <FormError error={archive ?? null} scope="assetDetail" />
      <FormError error={trash ?? null} scope="trash" />
    </div>
  );
}
