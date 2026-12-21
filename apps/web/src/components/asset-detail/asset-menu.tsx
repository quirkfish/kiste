import type { Asset } from "@quirkfish/kiste-api";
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

/** The dialogs a menu item opens. */
type MenuDialog = "guest" | "move" | "needed";

/**
 * The "…" menu in the asset page header (ADR 0029): the rare asset actions New version, Guest link, Move, Needed for …,
 * Archive or Restore, and Move to trash. Each item is named like the button that used to be in the header; what the role
 * does not allow is missing, and without any item the menu is missing. A dialog opens only once the menu is closed and
 * has returned focus to its button: focus returns there after the dialog. `version` is the shown version (preset for
 * the guest link), `onUpload` receives the file for the new version; without `onUpload` "New version" is missing (a
 * set's page uses the same menu: Move, Archive, Trash).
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
      // A dialog without its own trigger would return focus to nobody: it goes to "…" as soon as the dialog no longer
      // holds it (the trap lasts until the next render).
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
            // Only now the dialog: focus is back on the button and returns there after the dialog.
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
          {/* In the trash there is only Restore (`TrashNotice`): no archive, no purpose, no second trashing. */}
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
              {/* A needed asset cannot be trashed (ADR 0028). */}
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
            // Copy the list before resetting; only the reset lets the same file be chosen again.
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

/** What went wrong when archiving or trashing, below the header; the messages say what they were about. */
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
