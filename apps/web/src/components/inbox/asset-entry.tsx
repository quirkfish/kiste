import type { Asset, UserRef, Version } from "@kiste/api";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { cn } from "cn";
import { ChevronDownIcon, ExternalLinkIcon } from "lucide-react";
import { type KeyboardEvent, useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { assetQuery, commentsQuery, meQuery, statusChangesQuery, versionsQuery } from "@/api";
import { Actor } from "@/components/actor";
import { StatusBadge } from "@/components/asset-badges";
import { MetadataDiffTable } from "@/components/asset-detail/metadata-diff";
import { DecisionBar } from "@/components/inbox/decision-bar";
import {
  ArchiveEntryButton,
  DetailHeader,
  type DetailProps,
  TurnBand,
} from "@/components/inbox/detail-parts";
import { FeedbackCard } from "@/components/inbox/feedback-card";
import { type CompareMode, InboxCompare } from "@/components/inbox/inbox-compare";
import { useShortcuts } from "@/components/shortcuts";
import { EmptyState, ErrorState, LoadingState } from "@/components/states";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useCan } from "@/lib/can";
import { buildThreads } from "@/lib/comments";
import { hardError } from "@/lib/errors";
import { useWide } from "@/lib/hooks";
import { feedbackThreads } from "@/lib/inbox";
import { neighbour } from "@/lib/status";
import { imageSize } from "@/lib/version-info";

/**
 * Die Karte „Was <Agent> geändert hat“: die Unterschiede von Prompt, Seed und Parametern und die Notiz der Version. Am
 * Rechner steht sie offen da; am Handy ist sie zugeklappt, damit das Bild und das Feedback vorn stehen.
 */
function ChangesCard({
  a,
  b,
  creator,
  className,
}: {
  a: Version;
  b: Version;
  creator: UserRef | null;
  className?: string;
}) {
  const { t } = useTranslation();
  const id = useId();
  const wide = useWide();
  const title = (
    <>
      {creator && <Actor user={creator} size="md" className="size-[22px]" />}
      <h3 id={id} className="font-bold text-sm">
        {t("inbox.changes.title", {
          name: creator?.name,
          context: creator ? undefined : "anon",
        })}
      </h3>
      <span className="mono ml-auto text-muted-foreground text-xs">
        {t("inbox.version", { number: a.number })} → {t("inbox.version", { number: b.number })}
      </span>
    </>
  );
  const body = (
    <>
      <MetadataDiffTable a={a} b={b} />
      {b.note && (
        <p className="whitespace-pre-line break-words text-[13.5px]">
          <span className="text-muted-foreground">{t("inbox.changes.note")}</span> <q>{b.note}</q>
        </p>
      )}
    </>
  );
  const frame = cn("min-w-0 content-start rounded-xl border bg-muted/40", className);
  return wide ? (
    <section aria-labelledby={id} className={cn(frame, "grid gap-2.5 px-4 py-3.5")}>
      <div className="flex items-center gap-2">{title}</div>
      {body}
    </section>
  ) : (
    <details className={cn(frame, "group")}>
      <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 px-4 [&::-webkit-details-marker]:hidden">
        {title}
        <ChevronDownIcon className="size-4 shrink-0 group-open:rotate-180" aria-hidden />
      </summary>
      <div className="grid gap-2.5 px-4 pb-3.5">{body}</div>
    </details>
  );
}

/** Die Typen, deren Viewer eine Bühne hat (`role="application"`): Auf ihr ruhen die Tasten der Seite. */
const STAGE_TYPES: readonly string[] = ["image", "model"];

/**
 * Ein Asset im Eingang. Oben Kopf und Hinweisband, dann Vorher und Nachher (die Version davor und die des Eintrags,
 * `InboxCompare`) und zwei Karten: was der Agent geändert hat und dein Feedback dazu. Bei „Wartet auf dich“ steht unten
 * die Entscheidungsleiste; bei „Wartet auf Agenten“ zeigt das Detail, worauf der Agent wartet (offene Threads,
 * Verwerfung), und „Nachfassen“ schreibt einen Kommentar. Alles lädt der Eintrag selbst; Kopf und Band stehen sofort.
 */
export function AssetEntry({
  entry,
  side,
  position,
  onMove,
  onBack,
  onArchived,
  mode,
  onModeChange,
  onDone,
}: DetailProps & {
  mode: CompareMode | undefined;
  onModeChange: (mode: CompareMode) => void;
  /** Eine Entscheidung oder ein Kommentar ist durch: die Ansage dazu und ob die Ansicht zum nächsten Eintrag springt. */
  onDone: (ref: string, message: string, advance: boolean) => void;
}) {
  const { t } = useTranslation();
  const asset = useQuery(assetQuery(entry.projectSlug, entry.slug));
  // Der Eintrag zeigt die neueste Version; die Liste der Versionen darf nicht älter sein als er.
  const versions = useQuery({ ...versionsQuery(entry.assetId), staleTime: 0 });
  const comments = useQuery(commentsQuery(entry.assetId));
  const rejected = entry.reasons.includes("rejected");
  const statusChanges = useQuery({ ...statusChangesQuery(entry.assetId), enabled: rejected });
  const me = useQuery(meQuery).data;
  // Kommentieren (Leiste, `c`, „Nachfassen“) braucht `comment` im Projekt; Freigeben und Verwerfen prüft die Leiste selbst.
  // Wer nicht kommentieren darf, darf auch nicht entscheiden (die Rollen sind eine Leiter): Dann gibt es keine Leiste.
  const mayComment = useCan(entry.projectSlug, "comment");
  const [composing, setComposing] = useState(false);
  const textarea = useRef<HTMLTextAreaElement>(null);
  const root = useRef<HTMLDivElement>(null);

  const shown = versions.data?.find((version) => version.number === entry.currentVersion);
  // Der Eintrag kann neuer sein als die Liste der Versionen (ein Agent hat geliefert, während er offen war): Fehlt seine
  // Version, lädt die Liste einmal neu, bevor „gibt es nicht“ erscheint.
  const [refetchedFor, setRefetchedFor] = useState<number>();
  const waiting =
    versions.isSuccess &&
    entry.currentVersion !== null &&
    !shown &&
    refetchedFor !== entry.currentVersion;
  const { isFetching: versionsFetching, refetch: refetchVersions } = versions;
  useEffect(() => {
    if (waiting && !versionsFetching) {
      setRefetchedFor(entry.currentVersion ?? undefined);
      void refetchVersions();
    }
  }, [waiting, versionsFetching, refetchVersions, entry.currentVersion]);
  const previousNumber =
    shown && versions.data ? neighbour(versions.data, shown.number, -1) : undefined;
  const previous = versions.data?.find((version) => version.number === previousNumber);
  const threads = feedbackThreads(
    buildThreads(comments.data ?? []),
    me,
    entry.currentVersion ?? 0,
    { openOnly: side === "agents" },
  );
  // Die Begründung der letzten Verwerfung dieser Version, falls es eine gab.
  const rejection = statusChanges.data
    ?.filter((change) => change.to === "rejected" && change.version === entry.currentVersion)
    .at(-1)?.reason;

  function openEditor() {
    if (composing) textarea.current?.focus();
    else setComposing(true);
  }
  useShortcuts([
    ...(shown && mayComment
      ? [{ key: "c", description: "comments.shortcut", handler: openEditor }]
      : []),
    ...(STAGE_TYPES.includes(entry.type)
      ? [{ key: "Escape", description: "inbox.shortcuts.leaveStage", stage: true as const }]
      : []),
  ]);

  // Schließt der Editor (Esc, Abbrechen, Senden), geht der Fokus zu dem Knopf zurück, der ihn öffnete: Er stand im Editor,
  // der nun verschwindet.
  const wasComposing = useRef(false);
  useEffect(() => {
    if (wasComposing.current && !composing) {
      root.current?.querySelector<HTMLElement>("[data-inbox-compose]")?.focus();
    }
    wasComposing.current = composing;
  }, [composing]);

  // Die Bühne eines Viewers behält alle Tasten (Pfeile, +/−, P); Esc holt den Fokus aus ihr, danach gelten J, K, F, X und C
  // wieder. Was die Bühne selbst mit Esc tut (das Werkzeug beenden), geht vor (`defaultPrevented`).
  function leaveStage(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key !== "Escape" || event.defaultPrevented) return;
    if (!(event.target instanceof Element) || !event.target.matches('[role="application"]')) return;
    root.current?.querySelector<HTMLElement>("[data-inbox-focus]")?.focus({ preventScroll: true });
  }

  const size = shown && imageSize(shown);
  const status = shown?.status ?? entry.status;
  const loaded = asset.data && shown && versions.data;
  const feedback = (assetData: Asset, versionList: Version[], version: Version) => (
    <FeedbackCard
      asset={assetData}
      versions={versionList}
      shown={version}
      me={me}
      threads={threads}
      composing={composing && mayComment}
      textareaRef={textarea}
      onCompose={side === "agents" && mayComment ? openEditor : undefined}
      onClose={() => setComposing(false)}
      onSent={() => {
        setComposing(false);
        // In „Wartet auf dich“ und „Vorgelegt“ legt der Kommentar den Ball zum Agenten: Der Eintrag geht, die Ansicht
        // springt weiter (ein offener Wurzelthread beendet `fix_reported` wie `review`).
        onDone(entry.ref, t("inbox.announce.commented", { name: entry.name }), side !== "agents");
      }}
    />
  );
  // Scheitert die Liste der Kommentare, steht an der Stelle der Karte der Fehler: Keine Threads zu zeigen hieße, es gäbe keine.
  const feedbackSlot = (assetData: Asset, versionList: Version[], version: Version) =>
    hardError(comments) ? (
      <ErrorState error={comments.error} onRetry={() => comments.refetch()} />
    ) : (
      feedback(assetData, versionList, version)
    );

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: fängt nur Esc der Bühne eines Viewers ab, die Bedienung bleibt bei den Elementen darin
    <div ref={root} onKeyDown={leaveStage} className="flex min-h-0 flex-1 flex-col">
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="grid gap-3 px-6 pt-[18px] pb-4 max-lg:px-4">
          <DetailHeader
            entry={entry}
            position={position}
            onMove={onMove}
            onBack={onBack}
            chips={
              <>
                {status && <StatusBadge status={status} />}
                <Badge>
                  {t(`assets.type.${entry.type}`)}
                  {size && ` · ${size.width} × ${size.height}`}
                </Badge>
              </>
            }
            actions={
              <>
                <ArchiveEntryButton entry={entry} onArchived={onArchived} />
                <Button asChild variant="outline" size="sm">
                  <Link
                    to="/p/$project/a/$asset"
                    params={{ project: entry.projectSlug, asset: entry.slug }}
                    search={{ v: entry.currentVersion ?? undefined }}
                  >
                    <ExternalLinkIcon />
                    {/* Am Handy nur das Symbol: Der Platz neben Titel und Marken ist knapp, der Name bleibt. */}
                    <span className="max-lg:sr-only">{t("inbox.header.openAsset")}</span>
                  </Link>
                </Button>
              </>
            }
          />
          <TurnBand entry={entry} side={side} rejection={rejection} />
          {hardError(asset) ? (
            <ErrorState error={asset.error} onRetry={() => asset.refetch()} />
          ) : hardError(versions) ? (
            <ErrorState error={versions.error} onRetry={() => versions.refetch()} />
          ) : !loaded ? (
            versions.isFetching || asset.isPending || waiting ? (
              <LoadingState rows={1} rowClassName="aspect-video" />
            ) : (
              <EmptyState
                title={t("assetDetail.versionNotFound", { number: entry.currentVersion })}
              />
            )
          ) : (
            <>
              {/* Bei „Wartet auf Agenten“ steht vorn, worauf der Agent wartet; sonst zuerst das Bild. */}
              {side === "agents" && feedbackSlot(asset.data, versions.data, shown)}
              <InboxCompare
                asset={asset.data}
                a={previous}
                b={shown}
                mode={mode}
                onModeChange={onModeChange}
              />
              {side !== "agents" && (
                <div className="grid grid-cols-[repeat(auto-fit,minmax(min(320px,100%),1fr))] gap-3">
                  {/* Am Handy steht das Feedback vor der Karte der Änderungen (die zugeklappt ist). */}
                  {previous && (
                    <ChangesCard
                      a={previous}
                      b={shown}
                      creator={shown.creator}
                      className="max-lg:order-2"
                    />
                  )}
                  {feedbackSlot(asset.data, versions.data, shown)}
                </div>
              )}
            </>
          )}
        </div>
      </div>
      {side !== "agents" && loaded && mayComment && (
        <DecisionBar
          asset={asset.data}
          version={shown}
          onComment={openEditor}
          onDecided={(message) => onDone(entry.ref, message, true)}
        />
      )}
    </div>
  );
}
