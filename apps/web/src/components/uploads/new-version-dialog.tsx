import { DESCRIPTION_MAX_LENGTH } from "@kiste/core";
import type { Asset } from "@quirkfish/kiste-api";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { TextAreaField } from "@/components/form";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useUploadQueue } from "@/components/uploads/use-uploads";
import { formatBytes } from "@/lib/format";

/**
 * Dialog for a new version of an asset from `file`: asks for a change note, then adds it to the upload queue. Without
 * `file` it is closed; the note is discarded on close and starts fresh on open.
 */
export function NewVersionDialog({
  asset,
  file,
  onClose,
}: {
  asset: Asset;
  file: File | null;
  onClose: () => void;
}) {
  const { t, i18n } = useTranslation();
  return (
    <Dialog open={file !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("uploads.version.title", { name: asset.name })}</DialogTitle>
          <DialogDescription>
            {file &&
              t("uploads.version.file", {
                name: file.name,
                size: formatBytes(file.size, i18n.resolvedLanguage),
              })}
          </DialogDescription>
        </DialogHeader>
        {file && <NewVersionForm asset={asset} file={file} onDone={onClose} />}
      </DialogContent>
    </Dialog>
  );
}

function NewVersionForm({ asset, file, onDone }: { asset: Asset; file: File; onDone: () => void }) {
  const { t } = useTranslation();
  const queue = useUploadQueue();
  const [note, setNote] = useState("");

  return (
    <form
      className="grid gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        queue.add([file], { kind: "version", asset, note });
        onDone();
      }}
    >
      <TextAreaField
        label={t("uploads.version.note")}
        value={note}
        onChange={(e) => setNote(e.target.value)}
        maxLength={DESCRIPTION_MAX_LENGTH}
        rows={3}
      />
      <DialogFooter>
        <DialogClose asChild>
          <Button type="button" variant="outline">
            {t("common.cancel")}
          </Button>
        </DialogClose>
        <Button type="submit">{t("uploads.version.submit")}</Button>
      </DialogFooter>
    </form>
  );
}
