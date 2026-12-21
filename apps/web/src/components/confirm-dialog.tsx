import type { ComponentProps, ReactNode } from "react";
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
 * Confirmation before an action that is hard or impossible to undo (revoke a token, deactivate an agent).
 * The caller controls `open`; `onConfirm` triggers the action and closes the dialog once it succeeded. An error
 * (`error`) stays in the dialog so the person can retry or cancel. `children` go between the description and the error, for
 * a short summary of what the action affects.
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
  children,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: string;
  confirmLabel: string;
  /** Red confirm button; `false` for harmless confirmations. */
  destructive?: boolean;
  pending: boolean;
  error: Error | null;
  errorScope?: string;
  onConfirm: () => void;
  /** Where focus goes after closing (the dialog has no trigger Radix knows about). */
  onCloseAutoFocus?: ComponentProps<typeof DialogContent>["onCloseAutoFocus"];
  children?: ReactNode;
}) {
  const { t } = useTranslation();
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent onCloseAutoFocus={onCloseAutoFocus}>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        {children}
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
