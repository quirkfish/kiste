import { type Account, unwrap } from "@kiste/api";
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

/** Was eine Karte nach Rückfrage tut: deaktivieren, aktivieren, zum Admin machen, Admin-Recht entziehen. */
type AccountAction = "disable" | "enable" | "grant" | "revoke";

/** Die Anfrage zu einer Aktion; jede liefert das Konto danach. */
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
 * Ein Mensch mit Name, Handle, den Marken „Admin“, „Deaktiviert“ und „Du“ und der letzten Aktivität; Deaktivieren bzw.
 * Aktivieren und das Admin-Recht ändern sich jeweils nach Rückfrage. Bei der eigenen Karte fehlen Deaktivieren und
 * Entziehen: Der Server lehnt beides mit `self_change` ab. Was er sonst ablehnt (`last_admin`), zeigt der Dialog. Für ein
 * aktives Konto stellt „Reset-Link“ einen Link zum Setzen eines neuen Passworts aus (#204); ein offener steht mit seiner
 * Frist auf der Karte.
 */
export function AccountCard({ account }: { account: Account }) {
  const { t, i18n } = useTranslation();
  const { me } = useRouteContext({ from: "/_app" });
  const queryClient = useQueryClient();
  const [confirming, setConfirming] = useState(false);
  const [resetting, setResetting] = useState(false);
  // Was der Dialog fragt, steht beim Öffnen fest: Nach der Änderung zeigt die Karte den neuen Zustand, der Dialog soll in
  // seiner Ausblendzeit nicht schon die Gegenfrage stellen.
  const [action, setAction] = useState<AccountAction>("disable");
  /** Der Knopf, der den Dialog geöffnet hat: Dorthin kehrt der Fokus zurück. */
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
          {/* Kein Reset-Link für ein deaktiviertes Konto (der Server antwortet 409 `account_disabled`) und keiner für sich
              selbst: Das eigene Passwort ändert die Konto-Seite. */}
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
          // Zurück zum auslösenden Knopf, auch wenn der Browser ihn beim Klick nicht fokussiert hat (Safari). Gibt es ihn
          // nicht mehr (aus „Deaktivieren“ wurde „Aktivieren“), bleibt es beim Standard von Radix.
          if (opener.current?.isConnected) {
            event.preventDefault();
            opener.current.focus();
          }
        }}
      />
    </li>
  );
}
