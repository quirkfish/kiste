import { STATUS_REASON_MAX_LENGTH } from "@kiste/core";
import { type ComponentProps, useState } from "react";
import { useTranslation } from "react-i18next";
import { TextAreaField } from "@/components/form";
import { StatusError } from "@/components/status/status-error";
import { Button } from "@/components/ui/button";
import {
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

/** Das Formular: Es lebt nur, solange der Dialog offen ist, so beginnt die Begründung bei jedem Öffnen leer. */
function RejectForm({
  pending,
  error,
  onSubmit,
}: {
  pending: boolean;
  error: Error | null;
  onSubmit: (reason: string | undefined) => void;
}) {
  const { t } = useTranslation();
  const [reason, setReason] = useState("");
  return (
    <form
      className="grid gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit(reason.trim() || undefined);
      }}
    >
      <TextAreaField
        label={t("status.rejectDialog.reason")}
        hint={t("status.rejectDialog.hint", { max: STATUS_REASON_MAX_LENGTH })}
        maxLength={STATUS_REASON_MAX_LENGTH}
        value={reason}
        onChange={(event) => setReason(event.target.value)}
      />
      <StatusError error={error} />
      <DialogFooter>
        <DialogClose asChild>
          <Button type="button" variant="outline">
            {t("common.cancel")}
          </Button>
        </DialogClose>
        <Button type="submit" variant="destructive" disabled={pending}>
          {t("status.rejectDialog.submit")}
        </Button>
      </DialogFooter>
    </form>
  );
}

/**
 * Inhalt des Dialogs zum Verwerfen einer Version: eine Begründung, die leer bleiben darf (der Server speichert dann
 * keine). Sie steht danach im Verlauf der Version und in der Zeitleiste der Kommentare, auch für Agenten. Der Dialog
 * liegt in einem `Dialog` der Aufrufer.
 */
export function RejectDialogContent({
  version,
  pending,
  error,
  onSubmit,
  ...props
}: {
  version: number;
  pending: boolean;
  error: Error | null;
  /** Die Begründung ohne Rand; `undefined`, wenn sie leer ist. */
  onSubmit: (reason: string | undefined) => void;
} & Omit<ComponentProps<typeof DialogContent>, "children" | "onSubmit">) {
  const { t } = useTranslation();
  return (
    <DialogContent {...props}>
      <DialogHeader>
        <DialogTitle>{t("status.rejectDialog.title", { number: version })}</DialogTitle>
        <DialogDescription>{t("status.rejectDialog.description")}</DialogDescription>
      </DialogHeader>
      <RejectForm pending={pending} error={error} onSubmit={onSubmit} />
    </DialogContent>
  );
}
