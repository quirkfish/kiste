import { type Invitation, unwrap } from "@kiste/api";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { client, INVITATIONS_KEY, invitationsQuery } from "@/api";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { EmptyState, ErrorState, LoadingState } from "@/components/states";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { hardError } from "@/lib/errors";
import { formatDate, formatDateTime } from "@/lib/format";
import { NEVER_PAUSE } from "@/lib/mutation-mode";
import { cn } from "@/lib/utils";

/** Farbe der Status-Marke: offen hervorgehoben, widerrufen rot, benutzt und abgelaufen gedämpft. */
const STATUS_CLASS: Record<Invitation["status"], string | undefined> = {
  pending: "bg-primary/10 text-primary",
  used: undefined,
  revoked: "bg-destructive/10 text-destructive",
  expired: undefined,
};

/** Zeitpunkt mit Datum, das volle Datum mit Uhrzeit als Tooltip. */
function When({ iso }: { iso: string }) {
  const { i18n } = useTranslation();
  return (
    <time dateTime={iso} title={formatDateTime(iso, i18n.resolvedLanguage)}>
      {formatDate(iso, i18n.resolvedLanguage)}
    </time>
  );
}

/** Was aus der Einladung wurde: gültig bis, benutzt von, widerrufen am, abgelaufen am. */
function Outcome({ invitation }: { invitation: Invitation }) {
  const { t } = useTranslation();
  switch (invitation.status) {
    case "pending":
      return (
        <>
          {t("invitations.list.validUntil")} <When iso={invitation.expiresAt} />
        </>
      );
    case "used":
      return invitation.usedBy
        ? t("invitations.list.usedBy", { handle: invitation.usedBy.handle })
        : t("invitations.status.used");
    case "revoked":
      return (
        <>
          {t("invitations.list.revokedAt")}{" "}
          <When iso={invitation.revokedAt ?? invitation.expiresAt} />
        </>
      );
    case "expired":
      return (
        <>
          {t("invitations.list.expiredAt")} <When iso={invitation.expiresAt} />
        </>
      );
  }
}

/**
 * Eine Einladung: Notiz oder Namensvorschlag, Status-Marke, Frist bzw. Konto, Projekte mit Rolle; eine offene lässt sich
 * nach Rückfrage widerrufen. Danach geht der Fokus auf die Karte (die Schaltfläche ist dann weg).
 */
function InvitationItem({ invitation }: { invitation: Invitation }) {
  const { t, i18n } = useTranslation();
  const queryClient = useQueryClient();
  const [confirming, setConfirming] = useState(false);
  const item = useRef<HTMLLIElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const title =
    invitation.note ||
    invitation.suggestedName ||
    t("invitations.list.untitled", {
      date: formatDate(invitation.createdAt, i18n.resolvedLanguage),
    });

  const revoke = useMutation({
    ...NEVER_PAUSE,
    mutationFn: async () =>
      unwrap(
        await client.api.POST("/invitations/{id}/revoke", {
          params: { path: { id: invitation.id } },
        }),
      ),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: INVITATIONS_KEY });
      setConfirming(false);
    },
  });

  return (
    <li
      ref={item}
      tabIndex={-1}
      className="grid min-w-0 gap-2 rounded-xl border bg-card p-4 text-card-foreground outline-none focus-visible:ring-3 focus-visible:ring-ring"
    >
      <div className="flex flex-wrap items-start gap-x-3 gap-y-2">
        <div className="min-w-0 flex-1">
          <h3 className="break-words font-medium">{title}</h3>
          {invitation.note && invitation.suggestedName && (
            <p className="break-words text-muted-foreground text-xs">
              {t("invitations.list.suggestedName", { name: invitation.suggestedName })}
            </p>
          )}
          <p className="text-muted-foreground text-xs">
            <Outcome invitation={invitation} />
          </p>
        </div>
        <Badge className={cn(STATUS_CLASS[invitation.status])}>
          {t(`invitations.status.${invitation.status}`)}
        </Badge>
      </div>
      {invitation.memberships.length === 0 ? (
        <p className="text-muted-foreground text-sm">{t("invitations.list.noProjects")}</p>
      ) : (
        <ul className="flex flex-wrap gap-1" aria-label={t("invitations.list.projects")}>
          {invitation.memberships.map(({ project, role }) => (
            <li key={project.id} className="min-w-0">
              <Badge className="max-w-full whitespace-normal break-words">
                {t("invitations.list.membership", {
                  project: project.name,
                  role: t(`roles.${role}`),
                })}
              </Badge>
            </li>
          ))}
        </ul>
      )}
      {invitation.status === "pending" && (
        <div>
          <Button
            ref={button}
            variant="ghost"
            size="sm"
            aria-label={t("invitations.list.revokeLabel", { title })}
            onClick={() => {
              revoke.reset();
              setConfirming(true);
            }}
          >
            {t("invitations.list.revoke")}
          </Button>
        </div>
      )}
      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        title={t("invitations.revoke.title", { title })}
        description={t("invitations.revoke.description")}
        confirmLabel={t("invitations.revoke.confirm")}
        pending={revoke.isPending}
        error={revoke.error}
        errorScope="invitations"
        onConfirm={() => revoke.mutate()}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          (button.current?.isConnected ? button.current : item.current)?.focus();
        }}
      />
    </li>
  );
}

/** Einladungen, neueste zuerst, auch benutzte, widerrufene und abgelaufene; mit Leerzustand. */
export function InvitationList() {
  const { t } = useTranslation();
  const invitations = useQuery(invitationsQuery);

  if (invitations.isPending) return <LoadingState rows={2} />;
  if (hardError(invitations)) {
    return <ErrorState error={invitations.error} onRetry={() => invitations.refetch()} />;
  }
  if (invitations.data.length === 0) {
    return (
      <EmptyState title={t("invitations.list.empty")} hint={t("invitations.list.emptyHint")} />
    );
  }
  return (
    <ul className="grid gap-3" aria-label={t("invitations.list.label")}>
      {invitations.data.map((invitation) => (
        <InvitationItem key={invitation.id} invitation={invitation} />
      ))}
    </ul>
  );
}
