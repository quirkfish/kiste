import { unwrap } from "@kiste/api";
import type { InboxSide } from "@kiste/core";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { cn } from "cn";
import {
  ArchiveIcon,
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  ChevronUpIcon,
} from "lucide-react";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { client, projectsQuery } from "@/api";
import { Actor } from "@/components/actor";
import { useAssetUpdate } from "@/components/asset-detail/use-asset-update";
import { FormError } from "@/components/form";
import { Button } from "@/components/ui/button";
import { useCan } from "@/lib/can";
import { formatDateTime } from "@/lib/format";
import type { InboxEntry } from "@/lib/inbox";

/** Was jede Ansicht eines Eintrags bekommt; `InboxPage` verteilt es. */
export type DetailProps = {
  entry: InboxEntry;
  side: InboxSide;
  /** Die Stelle in der Liste: „n von m“; `more`: Es gibt noch Seiten, „weiter“ lädt die nächste. */
  position: { number: number; total: number; more: boolean };
  onMove: (step: 1 | -1) => void;
  /** Zurück zur Liste (am Handy, wo Liste und Detail je die ganze Seite sind). */
  onBack: () => void;
  /** Der Eintrag ist archiviert (#333): Die Seite bietet „Rückgängig“ an, der nächste rückt nach. */
  onArchived: (entry: InboxEntry) => void;
};

/**
 * Archivieren direkt aus dem Eingang (#333): für Erledigtes, über das niemand mehr entscheiden muss. Archivierte Assets
 * und Sets fallen aus allen Listen des Eingangs; die Aktion frischt sie über `ASSETS_KEY` auf. Nur ab Bearbeiter.
 */
export function ArchiveEntryButton({
  entry,
  onArchived,
}: Pick<DetailProps, "entry" | "onArchived">) {
  const { t } = useTranslation();
  const update = useAssetUpdate();
  const mayWrite = useCan(entry.projectSlug, "write");
  const archive = useMutation({
    mutationFn: async () =>
      unwrap(
        await client.api.POST("/assets/{id}/archive", { params: { path: { id: entry.assetId } } }),
      ),
    onSuccess: (asset) => {
      update(asset);
      onArchived(entry);
    },
  });
  if (!mayWrite) return null;
  return (
    <>
      <Button
        variant="outline"
        size="sm"
        disabled={archive.isPending}
        onClick={() => archive.mutate()}
      >
        <ArchiveIcon />
        {/* Am Handy nur das Symbol, wie „Asset öffnen“. */}
        <span className="max-lg:sr-only">{t("inbox.header.archive")}</span>
      </Button>
      <FormError error={archive.error} scope="assetDetail" />
    </>
  );
}

/**
 * Kopf des Details: Pfad (Projekt, Name), „n von m“ mit Pfeilen, darunter Name als Überschrift, die Marken (`chips`:
 * Status, Typ) und rechts die Aktionen. Die Überschrift nimmt den Fokus, wenn nach einer Entscheidung nichts anderes ihn
 * hat (`data-inbox-focus`).
 */
export function DetailHeader({
  entry,
  position,
  onMove,
  onBack,
  chips,
  actions,
}: Pick<DetailProps, "entry" | "position" | "onMove" | "onBack"> & {
  chips?: ReactNode;
  actions?: ReactNode;
}) {
  const { t } = useTranslation();
  // Die Seitenleiste hat die Projekte schon geladen; ohne Frist fragte jeder Wechsel des Eintrags neu.
  const projects = useQuery({ ...projectsQuery, staleTime: 60_000 });
  const projectName =
    projects.data?.find((project) => project.slug === entry.projectSlug)?.name ?? entry.projectSlug;
  const atEnd = (direction: 1 | -1) =>
    direction === -1 ? position.number <= 1 : position.number >= position.total && !position.more;

  return (
    <header className="grid min-w-0 gap-1.5">
      <div className="flex items-center gap-1.5 text-[13px] text-muted-foreground">
        <Button variant="ghost" size="sm" className="-ml-2 lg:hidden" onClick={onBack}>
          <ChevronLeftIcon />
          {t("inbox.header.back")}
        </Button>
        <Link
          to="/bibliothek"
          search={{ project: entry.projectSlug }}
          className="truncate underline underline-offset-3 max-lg:hidden"
        >
          {projectName}
        </Link>
        <ChevronRightIcon className="size-3.5 shrink-0 max-lg:hidden" aria-hidden />
        <span className="truncate max-lg:hidden">{entry.name}</span>
        <span className="ml-auto flex shrink-0 items-center gap-0.5">
          <span className="mr-1.5">
            {t("inbox.header.position", { number: position.number, total: position.total })}
          </span>
          {([-1, 1] as const).map((direction) => (
            <Button
              key={direction}
              variant="ghost"
              size="icon"
              aria-label={t(direction === -1 ? "inbox.header.previous" : "inbox.header.next")}
              aria-disabled={atEnd(direction) || undefined}
              onClick={() => !atEnd(direction) && onMove(direction)}
            >
              {direction === -1 ? <ChevronUpIcon /> : <ChevronDownIcon />}
            </Button>
          ))}
        </span>
      </div>
      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-2">
        <h2
          tabIndex={-1}
          data-inbox-focus
          className="min-w-0 break-words font-bold text-[28px] leading-tight tracking-tight outline-none"
        >
          {entry.name}
        </h2>
        {chips}
        {actions && <span className="ml-auto flex gap-2">{actions}</span>}
      </div>
    </header>
  );
}

/**
 * Das Band unter dem Kopf: Bei „Wartet auf dich“ sagt „Du bist dran“, warum; bei „Wartet auf Agenten“, bei wem der Ball
 * liegt. Je Grund ein Satz (der Eintrag kann mehrere haben), rechts seit wann. `rejection` ist die Begründung der
 * Verwerfung, falls es eine gab.
 */
export function TurnBand({
  entry,
  side,
  rejection,
}: {
  entry: InboxEntry;
  side: InboxSide;
  rejection?: string | null;
}) {
  const { t, i18n } = useTranslation();
  const { creator } = entry;
  const context = creator ? undefined : "anon";

  return (
    <div className="flex flex-wrap items-start gap-x-3 gap-y-1.5 rounded-[10px] bg-muted px-3 py-2.5 text-[13.5px]">
      {/* Unter „Vorgelegt“ ist niemand dran: keine Marke, die Zeile daneben sagt, was vorliegt. */}
      {side !== "pile" && (
        <span
          className={cn(
            "inline-flex h-[22px] items-center whitespace-nowrap rounded-full px-2.5 font-semibold text-xs",
            side === "me"
              ? "bg-signal text-signal-foreground"
              : "bg-secondary text-secondary-foreground",
          )}
        >
          {side === "me"
            ? t("inbox.turn.me")
            : t("inbox.turn.agent", { name: creator?.name, context })}
        </span>
      )}
      <ul className="grid min-w-48 flex-1 gap-1">
        {entry.reasons.map((reason) => (
          <li key={reason} className="flex items-start gap-1.5">
            {creator && reason !== "mentioned" && <Actor user={creator} className="mt-0.5" />}
            <span className="min-w-0">
              {t(`inbox.band.${reason}`, {
                context,
                name: creator?.name,
                number: entry.currentVersion,
                total: entry.counts?.total,
              })}
              {reason === "rejected" && rejection && (
                <span className="block text-muted-foreground">
                  {t("inbox.band.rejectedReason", { reason: rejection })}
                </span>
              )}
            </span>
          </li>
        ))}
      </ul>
      <span className="ml-auto text-muted-foreground max-sm:basis-full">
        {t("inbox.turn.since", { when: formatDateTime(entry.since, i18n.resolvedLanguage) })}
      </span>
    </div>
  );
}
