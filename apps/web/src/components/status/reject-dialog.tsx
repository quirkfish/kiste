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

/**
 * The form: it only lives while the dialog is open, so the reason starts empty on every open. Ctrl/Cmd+Enter in the
 * reason sends it, as in the comment field.
 */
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
        aria-keyshortcuts="Control+Enter Meta+Enter"
        onKeyDown={(event) => {
          // Like the comment field: Ctrl/Cmd+Enter sends; plain Enter is a new line.
          if (
            event.key === "Enter" &&
            (event.ctrlKey || event.metaKey) &&
            !event.nativeEvent.isComposing
          ) {
            event.preventDefault();
            if (!pending) event.currentTarget.form?.requestSubmit();
          }
        }}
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
 * Content of the dialog for rejecting a version: a reason that may stay empty (the server then stores none). It then
 * appears in the version's history and in the comments timeline, also for agents. The dialog sits inside the caller's
 * `Dialog`.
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
  /** The reason trimmed; `undefined` if it is empty. */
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
