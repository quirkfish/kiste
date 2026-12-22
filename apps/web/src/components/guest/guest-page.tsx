import { PRODUCT_NAME } from "@kiste/core";
import type { SharedAsset } from "@quirkfish/kiste-api";
import { useQuery } from "@tanstack/react-query";
import { DownloadIcon } from "lucide-react";
import { type ReactNode, useEffect, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { AssetSourceProvider } from "@/components/asset-detail/asset-source-context";
import { Viewer } from "@/components/asset-detail/viewer";
import { SourceLine } from "@/components/brand";
import { guestSource, toViewerAsset, toViewerVersion } from "@/components/guest/guest-source";
import { ErrorState, LoadingState } from "@/components/states";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { isNotFound } from "@/lib/errors";
import { formatDateTime } from "@/lib/format";
import { guestQuery } from "@/lib/guest";

/**
 * Frame of every guest page: narrow, without menu and sidebar, with its own margins for notch and home indicator
 * (`viewport-fit=cover` in `index.html`, `env(safe-area-inset-*)`), phone first (F-110, ADR 0015).
 */
function GuestFrame({ children }: { children: ReactNode }) {
  return (
    <main className="mx-auto grid min-h-dvh w-full max-w-3xl content-start gap-4 pt-[max(1rem,env(safe-area-inset-top))] pr-[max(1rem,env(safe-area-inset-right))] pb-[max(1rem,env(safe-area-inset-bottom))] pl-[max(1rem,env(safe-area-inset-left))]">
      <p className="font-semibold text-muted-foreground text-sm">{PRODUCT_NAME}</p>
      {children}
      <SourceLine />
    </main>
  );
}

/**
 * The link is not usable: unknown, expired, revoked or suspended. One text for all cases, without a reason and without
 * "Try again", like the server (one 404 for all, ADR 0019).
 */
function InvalidGuestLink() {
  const { t } = useTranslation();
  return (
    <GuestFrame>
      <h1 className="font-semibold text-2xl">{t("guest.invalid.title")}</h1>
      <p className="text-muted-foreground">{t("guest.invalid.hint")}</p>
    </GuestFrame>
  );
}

/** The shared version: name, type, "As of v<n>", the viewer via the guest source, download and "Valid until …". */
function SharedView({ token, shared }: { token: string; shared: SharedAsset }) {
  const { t, i18n } = useTranslation();
  const source = useMemo(() => guestSource(token, shared), [token, shared]);
  const asset = useMemo(() => toViewerAsset(shared), [shared]);
  const version = useMemo(() => toViewerVersion(shared), [shared]);
  const file = shared.version.file;

  useEffect(() => {
    const previous = document.title;
    document.title = `${shared.name} – ${PRODUCT_NAME}`;
    return () => {
      document.title = previous;
    };
  }, [shared.name]);

  return (
    <GuestFrame>
      <header className="grid min-w-0 gap-2">
        <h1 className="font-semibold text-2xl [overflow-wrap:anywhere]">{shared.name}</h1>
        <div className="flex flex-wrap items-center gap-2 text-muted-foreground text-sm">
          <Badge>{t(`assets.type.${shared.type}`)}</Badge>
          <span>{t("guest.version", { number: shared.version.number })}</span>
        </div>
      </header>
      <AssetSourceProvider value={source}>
        <Viewer asset={asset} version={version} />
      </AssetSourceProvider>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <Button asChild className="min-h-11 min-w-11">
          <a href={source.fileUrl(file.path)} download>
            <DownloadIcon />
            {t("guest.download")}
          </a>
        </Button>
        <p className="text-muted-foreground text-sm">
          {t("guest.validUntil", {
            date: formatDateTime(shared.expiresAt, i18n.resolvedLanguage),
          })}
        </p>
      </div>
    </GuestFrame>
  );
}

/**
 * The guest page `/s/<token>` (F-76, ADR 0019): no account, no app frame, view only. It requests only
 * `/api/v1/shared/<token>…`. Every 404 shows the error page, even on a refetch with data already loaded (TanStack Query
 * keeps `data` on an error); another error on refetch leaves the page as is, and without data it shows the message
 * with "Try again".
 */
export function GuestPage({ token }: { token: string }) {
  const { t } = useTranslation();
  const query = useQuery(guestQuery(token));
  if (query.error && isNotFound(query.error)) return <InvalidGuestLink />;
  if (query.data) return <SharedView token={token} shared={query.data} />;
  return (
    <GuestFrame>
      <h1 className="font-semibold text-2xl">{t("guest.title")}</h1>
      {query.error ? (
        <ErrorState error={query.error} onRetry={() => void query.refetch()} />
      ) : (
        <LoadingState rows={2} rowClassName="h-48" />
      )}
    </GuestFrame>
  );
}
