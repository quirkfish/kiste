import { type Account, unwrap } from "@quirkfish/kiste-api";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useRouteContext } from "@tanstack/react-router";
import { type MouseEvent, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ACCOUNTS_KEY, client } from "@/api";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { formatDateTime, formatRelative } from "@/lib/format";
import { NEVER_PAUSE } from "@/lib/mutation-mode";
import { ResetLinkDialog } from "./reset-link-dialog";

/** What a card does after confirmation: deactivate, activate, make admin, revoke admin. */
type AccountAction = "disable" | "enable" | "grant" | "revoke";

/** The request behind an action; each returns the account afterwards. */
async function perform(id: string, action: AccountAction) {
  const params = { path: { id } };
  if (action === "disable" || action === "enable") {
    return unwrap(
      await client.api.POST(
        action === "disable" ? "/accounts/{id}/disable" : "/accounts/{id}/enable",
        { params },
      ),
    );
  }
  return unwrap(
    await client.api.PATCH("/accounts/{id}", { params, body: { isAdmin: action === "grant" } }),
  );
}

/**
 * A person with name, handle, the badges "Admin", "Deactivated" and "You", and the last activity; deactivating or
 * activating and changing the admin right each ask for confirmation first. Your own card has no deactivate and no
 * revoke: the server rejects both with `self_change`. Other rejections (`last_admin`) are shown in the dialog. For an
 * active account, "Reset link" issues a link for setting a new password; an open one is shown on the card with its
 * expiry.
 */
export function AccountCard({ account }: { account: Account }) {
  const { t, i18n } = useTranslation();
  const { me } = useRouteContext({ from: "/_app" });
  const queryClient = useQueryClient();
  const [confirming, setConfirming] = useState(false);
  const [resetting, setResetting] = useState(false);
  // Fix the dialog's question when it opens: after the change the card shows the new state, and the dialog must not
  // ask the opposite question while it fades out.
  const [action, setAction] = useState<AccountAction>("disable");
  /** The button that opened the dialog: focus returns there. */
  const opener = useRef<HTMLButtonElement | null>(null);
  const self = account.id === me.id;
  const disabled = account.disabledAt !== null;

  const change = useMutation({
    ...NEVER_PAUSE,
    mutationFn: () => perform(account.id, action),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ACCOUNTS_KEY });
      setConfirming(false);
    },
  });

  const ask = (next: AccountAction) => (event: MouseEvent<HTMLButtonElement>) => {
    opener.current = event.currentTarget;
    change.reset();
    setAction(next);
    setConfirming(true);
  };

  const toggle: AccountAction | null = disabled ? "enable" : self ? null : "disable";
  const admin: AccountAction | null = !account.isAdmin ? "grant" : self ? null : "revoke";
  const resettable = !disabled && !self;

  return (
    <li className="grid min-w-0 gap-3 rounded-xl border bg-card p-4 text-card-foreground">
      <div className="flex flex-wrap items-start gap-x-3 gap-y-2">
        <div className="min-w-0 flex-1">
          <h2 className="break-words font-medium">{account.name}</h2>
          <p className="break-all font-mono text-muted-foreground text-xs">@{account.handle}</p>
          <p className="text-muted-foreground text-xs">
            {account.lastActiveAt
              ? t("users.lastActive", {
                  when: formatRelative(account.lastActiveAt, i18n.resolvedLanguage),
                })
              : t("users.neverActive")}
          </p>
          {account.resetLink && (
            <p className="text-muted-foreground text-xs">
              {t("resetLink.open", {
                date: formatDateTime(account.resetLink.expiresAt, i18n.resolvedLanguage),
              })}
            </p>
          )}
        </div>
        <div className="flex flex-wrap gap-1">
          {self && <Badge>{t("users.you")}</Badge>}
          {account.isAdmin && <Badge>{t("users.admin")}</Badge>}
          {disabled && <Badge>{t("users.disabled")}</Badge>}
        </div>
      </div>
      {(toggle || admin || resettable) && (
        <div className="flex flex-wrap gap-1">
          {/* No reset link for a deactivated account (the server answers 409 `account_disabled`) and none for yourself:
              you change your own password on the account page. */}
          {resettable && (
            <Button
              variant="ghost"
              size="sm"
              aria-label={t("resetLink.actionLabel", { name: account.name })}
              onClick={() => setResetting(true)}
            >
              {t("resetLink.action")}
            </Button>
          )}
          {toggle && (
            <Button
              variant="ghost"
              size="sm"
              aria-label={t(`users.${toggle}Label`, { name: account.name })}
              onClick={ask(toggle)}
            >
              {t(`users.${toggle}`)}
            </Button>
          )}
          {admin && (
            <Button
              variant="ghost"
              size="sm"
              aria-label={t(`users.${admin}Label`, { name: account.name })}
              onClick={ask(admin)}
            >
              {t(`users.${admin}`)}
            </Button>
          )}
        </div>
      )}
      <ResetLinkDialog account={account} open={resetting} onOpenChange={setResetting} />
      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        title={t(`users.${action}Dialog.title`, { name: account.name })}
        description={t(`users.${action}Dialog.description`)}
        confirmLabel={t(`users.${action}Dialog.confirm`)}
        destructive={action === "disable"}
        pending={change.isPending}
        error={change.error}
        errorScope="users"
        onConfirm={() => change.mutate()}
        onCloseAutoFocus={(event) => {
          // Back to the triggering button, even if the browser did not focus it on click (Safari). If it is gone
          // ("Deactivate" became "Activate"), Radix's default applies.
          if (opener.current?.isConnected) {
            event.preventDefault();
            opener.current.focus();
          }
        }}
      />
    </li>
  );
}
