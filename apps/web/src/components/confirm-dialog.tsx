import type { ComponentProps } from "react";
import { useTranslation } from "react-i18next";
import { FormError } from "@/components/form";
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

/**
 * Rückfrage vor einer Aktion, die sich schwer oder gar nicht zurücknehmen lässt (Token widerrufen, Agent deaktivieren).
 * Der Aufrufer steuert `open`; `onConfirm` stößt die Aktion an und schließt den Dialog, wenn sie gelungen ist. Ein Fehler
 * (`error`) bleibt im Dialog stehen, damit man es erneut versuchen oder abbrechen kann.
 */
export function ConfirmDialog({
  open,
  onOpenChange,
  title,
  description,
  confirmLabel,
  destructive = true,
  pending,
  error,
  errorScope,
  onConfirm,
  onCloseAutoFocus,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: string;
  confirmLabel: string;
  /** Rote Bestätigung; für harmlose Rückfragen `false`. */
  destructive?: boolean;
  pending: boolean;
  error: Error | null;
  errorScope?: string;
  onConfirm: () => void;
  /** Wohin der Fokus nach dem Schließen geht (der Dialog hat keinen Auslöser, den Radix kennt). */
  onCloseAutoFocus?: ComponentProps<typeof DialogContent>["onCloseAutoFocus"];
}) {
  const { t } = useTranslation();
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent onCloseAutoFocus={onCloseAutoFocus}>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <FormError error={error} scope={errorScope} />
        <DialogFooter>
          <DialogClose asChild>
            <Button type="button" variant="outline">
              {t("common.cancel")}
            </Button>
          </DialogClose>
          <Button
            type="button"
            variant={destructive ? "destructive" : "default"}
            disabled={pending}
            onClick={onConfirm}
          >
            {confirmLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
