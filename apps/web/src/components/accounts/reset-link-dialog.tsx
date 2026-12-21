import { RESET_DEFAULT_HOURS } from "@kiste/core";
import { type Account, unwrap } from "@quirkfish/kiste-api";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ACCOUNTS_KEY, client } from "@/api";
import { FormError, SelectField } from "@/components/form";
import { type CreatedLink, LinkCreated } from "@/components/invitations/invite-created";
import { SecretDialog, type SecretGuard } from "@/components/invitations/secret-dialog";
import { Button } from "@/components/ui/button";
import {
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { formatDateTime } from "@/lib/format";
import { RESET_HOURS, type ResetHours } from "@/lib/invitations";
import { NEVER_PAUSE } from "@/lib/mutation-mode";

/** The new reset link plus the number of revoked tokens; lives only in the dialog's state. */
type CreatedReset = CreatedLink & { revokedTokens: number; revoked: boolean };

/**
 * "Reset link" dialog for an account (F-71, ADR 0017): revoke tokens (off by default) and validity (1 hour, 24 hours,
 * 7 days), then the one-time display of the link. The caller controls `open`. An open link of the account stops working
 * afterwards (the server revokes it).
 */
export function ResetLinkDialog({
  account,
  open,
  onOpenChange,
}: {
  account: Pick<Account, "id" | "name" | "resetLink">;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <SecretDialog open={open} onOpenChange={onOpenChange}>
      {(guard) => <ResetLinkBody account={account} guard={guard} />}
    </SecretDialog>
  );
}

function ResetLinkBody({
  account,
  guard,
}: {
  account: Pick<Account, "id" | "name" | "resetLink">;
  guard: SecretGuard;
}) {
  const { t, i18n } = useTranslation();
  const queryClient = useQueryClient();
  const [created, setCreated] = useState<CreatedReset>();
  const [revokeTokens, setRevokeTokens] = useState(false);
  const [hours, setHours] = useState<ResetHours>(RESET_DEFAULT_HOURS);
  // What was open when the dialog opened; after issuing, the card already shows the new link.
  const [open] = useState(account.resetLink);

  const issue = useMutation({
    ...NEVER_PAUSE,
    mutationFn: async () => {
      guard.onPendingChange(true);
      try {
        const response = unwrap(
          await client.api.POST("/accounts/{id}/password-reset", {
            params: { path: { id: account.id } },
            body: { revokeTokens, expiresInHours: hours },
          }),
        );
        // Token and link go only to the dialog; the mutation keeps only what is not secret.
        const { token: _token, url, ...rest } = response;
        setCreated({
          url,
          expiresAt: rest.expiresAt,
          revokedTokens: rest.revokedTokens,
          revoked: revokeTokens,
        });
        guard.onShown();
        return rest;
      } finally {
        guard.onPendingChange(false);
      }
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ACCOUNTS_KEY }),
  });

  if (created) {
    return (
      <LinkCreated
        title={t("resetLink.created.title")}
        description={t("resetLink.created.description", { name: account.name })}
        link={created}
        onDone={guard.close}
        notes={
          <div className="grid gap-1 text-sm">
            <p>{t("resetLink.created.replaces")}</p>
            {created.revoked && (
              <p>{t("resetLink.created.revokedTokens", { count: created.revokedTokens })}</p>
            )}
          </div>
        }
      />
    );
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle>{t("resetLink.dialog.title", { name: account.name })}</DialogTitle>
        <DialogDescription>{t("resetLink.dialog.description")}</DialogDescription>
      </DialogHeader>
      <form
        className="grid min-w-0 gap-4"
        aria-busy={issue.isPending}
        onSubmit={(event) => {
          event.preventDefault();
          issue.mutate();
        }}
      >
        <label className="flex items-start gap-2 text-sm max-lg:min-h-11 max-lg:items-center">
          <input
            type="checkbox"
            className="mt-0.5 size-4 shrink-0 accent-primary max-lg:mt-0"
            checked={revokeTokens}
            onChange={(event) => setRevokeTokens(event.target.checked)}
          />
          <span className="min-w-0">
            <span className="block">{t("resetLink.dialog.revokeTokens")}</span>
            <span className="block text-muted-foreground text-xs">
              {t("resetLink.dialog.revokeTokensHint")}
            </span>
          </span>
        </label>
        <SelectField
          label={t("resetLink.dialog.expires")}
          value={hours}
          onChange={(event) => setHours(Number(event.target.value) as ResetHours)}
        >
          {RESET_HOURS.map((choice) => (
            <option key={choice} value={choice}>
              {t(`resetLink.expiry.${choice}`)}
            </option>
          ))}
        </SelectField>
        {open && (
          <p className="text-muted-foreground text-sm">
            {t("resetLink.dialog.replaces", {
              date: formatDateTime(open.expiresAt, i18n.resolvedLanguage),
            })}
          </p>
        )}
        <FormError error={issue.error} scope="resetLink" />
        <DialogFooter>
          <DialogClose asChild>
            <Button type="button" variant="outline" disabled={issue.isPending}>
              {t("common.cancel")}
            </Button>
          </DialogClose>
          <Button type="submit" disabled={issue.isPending}>
            {t(issue.isPending ? "resetLink.dialog.submitting" : "resetLink.dialog.submit")}
          </Button>
        </DialogFooter>
      </form>
    </>
  );
}
