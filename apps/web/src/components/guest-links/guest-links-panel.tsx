import { type Asset, type ShareLink, unwrap } from "@kiste/api";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { client, GUEST_LINKS_KEY, guestLinksQuery, meQuery } from "@/api";
import { Actor } from "@/components/actor";
import { Panel } from "@/components/asset-detail/panel";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { ErrorState, LoadingState } from "@/components/states";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useCan } from "@/lib/can";
import { hardError } from "@/lib/errors";
import { formatDate, formatDateTime, formatRelative } from "@/lib/format";
import { mayRevoke, STATE_BADGE } from "@/lib/guest-links";
import { NEVER_PAUSE } from "@/lib/mutation-mode";
import { cn } from "@/lib/utils";

/** Beschriftung über einem Wert; schmale Spalten brechen lange Werte um statt die Seite zu verbreitern. */
function Detail({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-muted-foreground text-xs">{label}</dt>
      <dd className="break-words">{children}</dd>
    </div>
  );
}

/** Zeitpunkt, relativ oder als Datum, das volle Datum mit Uhrzeit als Tooltip. */
function When({ iso, relative = false }: { iso: string; relative?: boolean }) {
  const { i18n } = useTranslation();
  const locale = i18n.resolvedLanguage;
  return (
    <time dateTime={iso} title={formatDateTime(iso, locale)}>
      {relative ? formatRelative(iso, locale) : formatDate(iso, locale)}
    </time>
  );
}

/**
 * Ein Gast-Link: Etikett (oder „Ohne Etikett“), Version, Zustand als Abzeichen, Ersteller, Anlage, Ablauf, letzter Abruf,
 * bei `revoked` wer widerrufen hat, bei `suspended` der Grund. Ein aktiver oder ruhender lässt sich nach Rückfrage
 * widerrufen, wenn `mayRevoke` es erlaubt; danach geht der Fokus auf die Karte (die Schaltfläche ist dann weg).
 */
function GuestLinkItem({ link, revocable }: { link: ShareLink; revocable: boolean }) {
  const { t, i18n } = useTranslation();
  const queryClient = useQueryClient();
  const [confirming, setConfirming] = useState(false);
  const item = useRef<HTMLLIElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const title = link.label || t("guestLinks.item.untitled");

  const revoke = useMutation({
    ...NEVER_PAUSE,
    mutationFn: async () =>
      unwrap(
        await client.api.POST("/share-links/{id}/revoke", {
          params: { path: { id: link.id } },
        }),
      ),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: GUEST_LINKS_KEY });
      setConfirming(false);
    },
  });

  return (
    <li
      ref={item}
      tabIndex={-1}
      className="grid min-w-0 gap-2 rounded-lg border bg-card p-3 text-card-foreground outline-none focus-visible:ring-3 focus-visible:ring-ring"
    >
      <div className="flex flex-wrap items-start gap-x-3 gap-y-1">
        <div className="min-w-0 flex-1">
          <h3
            className={cn(
              "break-words font-medium text-sm",
              !link.label && "text-muted-foreground italic",
            )}
          >
            {title}
          </h3>
          <p className="text-muted-foreground text-xs">
            {t("guestLinks.item.version", { number: link.version })}
          </p>
        </div>
        <Badge className={cn(STATE_BADGE[link.state])}>{t(`guestLinks.state.${link.state}`)}</Badge>
      </div>
      {link.state === "suspended" && (
        <p className="text-amber-800 text-xs dark:text-amber-300">
          {t("guestLinks.item.suspendedReason")}
        </p>
      )}
      {link.state === "revoked" && (
        <p className="text-muted-foreground text-xs">
          {link.revokedBy
            ? t("guestLinks.item.revokedBy", { name: link.revokedBy.name })
            : t("guestLinks.item.revoked")}
          {link.revokedAt && (
            <>
              {" "}
              <When iso={link.revokedAt} relative />
            </>
          )}
        </p>
      )}
      <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-xs">
        <Detail label={t("guestLinks.item.createdBy")}>
          <span className="inline-flex min-w-0 items-center gap-1">
            <Actor user={link.createdBy} />
            <span className="break-words">{link.createdBy.name}</span>
          </span>
        </Detail>
        <Detail label={t("guestLinks.item.created")}>
          <When iso={link.createdAt} relative />
        </Detail>
        <Detail
          label={t(
            link.state === "expired" ? "guestLinks.item.expiredOn" : "guestLinks.item.validUntil",
          )}
        >
          <When iso={link.expiresAt} />
        </Detail>
        <Detail label={t("guestLinks.item.lastOpened")}>
          {link.lastAccessedAt ? (
            <When iso={link.lastAccessedAt} relative />
          ) : (
            t("guestLinks.item.neverOpened")
          )}
        </Detail>
      </dl>
      {revocable && (
        <div>
          <Button
            ref={button}
            variant="ghost"
            size="sm"
            aria-label={
              link.label
                ? t("guestLinks.item.revokeLabel", { label: link.label, number: link.version })
                : t("guestLinks.item.revokeLabelUntitled", {
                    number: link.version,
                    date: formatDateTime(link.createdAt, i18n.resolvedLanguage),
                  })
            }
            onClick={() => {
              revoke.reset();
              setConfirming(true);
            }}
          >
            {t("guestLinks.item.revoke")}
          </Button>
        </div>
      )}
      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        title={t("guestLinks.revoke.title", {
          title: link.label || t("guestLinks.item.version", { number: link.version }),
        })}
        description={t("guestLinks.revoke.description")}
        confirmLabel={t("guestLinks.revoke.confirm")}
        pending={revoke.isPending}
        error={revoke.error}
        errorScope="guestLinks"
        onConfirm={() => revoke.mutate()}
        onCloseAutoFocus={(event) => {
          // Widerrufen nimmt die Schaltfläche weg; dann bekommt die Karte den Fokus, sonst fiele er auf die Seite.
          event.preventDefault();
          (button.current?.isConnected ? button.current : item.current)?.focus();
        }}
      />
    </li>
  );
}

/**
 * Die Gast-Links eines Assets in der rechten Spalte (F-76, ADR 0019), in der Reihenfolge des Servers (neueste zuerst), auch
 * abgelaufene und widerrufene. Nur ab Bearbeiter (der Aufrufer prüft `useCan`); widerrufen dürfen der Ersteller und wer das
 * Projekt verwaltet. Auch bei archivierten Assets: ansehen und widerrufen.
 */
export function GuestLinksPanel({ asset }: { asset: Pick<Asset, "id" | "projectSlug"> }) {
  const { t } = useTranslation();
  const links = useQuery(guestLinksQuery(asset.id));
  const me = useQuery(meQuery).data;
  const mayManage = useCan(asset.projectSlug, "manage");

  return (
    <Panel title={t("guestLinks.panel.title")}>
      {links.isPending ? (
        <LoadingState rows={1} />
      ) : hardError(links) ? (
        <ErrorState error={links.error} onRetry={() => links.refetch()} />
      ) : links.data.length === 0 ? (
        <p className="text-muted-foreground text-sm">{t("guestLinks.panel.empty")}</p>
      ) : (
        <ul className="grid gap-2" aria-label={t("guestLinks.panel.label")}>
          {links.data.map((link) => (
            <GuestLinkItem key={link.id} link={link} revocable={mayRevoke(link, me, mayManage)} />
          ))}
        </ul>
      )}
    </Panel>
  );
}
