import type { Asset, Version } from "@kiste/api";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Tabs } from "radix-ui";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { assetQuery, commentsQuery, projectsQuery, versionsQuery } from "@/api";
import { AssetHeader } from "@/components/asset-detail/asset-header";
import { AssetTags } from "@/components/asset-detail/asset-tags";
import { AssetDescription } from "@/components/asset-detail/asset-title";
import { ChecksPanel } from "@/components/asset-detail/checks-panel";
import { FilesPanel } from "@/components/asset-detail/files-panel";
import { InGamePanel } from "@/components/asset-detail/in-game-panel";
import { MetadataPanel } from "@/components/asset-detail/metadata-panel";
import { OrientationEditProvider } from "@/components/asset-detail/model-orientation";
import { Panel } from "@/components/asset-detail/panel";
import { RunsPanel } from "@/components/asset-detail/runs-panel";
import { VersionList } from "@/components/asset-detail/version-list";
import { VersionStrip } from "@/components/asset-detail/version-strip";
import { Viewer } from "@/components/asset-detail/viewer";
import { STAGE_SLOT, useStageFit } from "@/components/asset-detail/viewer-ui";
import { CommentsPanel } from "@/components/comments/comments-panel";
import { GuestLinksPanel } from "@/components/guest-links/guest-links-panel";
import { PinsProvider } from "@/components/pins/pins-provider";
import { SpriteEditProvider } from "@/components/sprite/sprite-edit";
import { EmptyState, ErrorState, LoadingState } from "@/components/states";
import { Button } from "@/components/ui/button";
import { FileDropZone } from "@/components/uploads/file-input";
import { NewVersionDialog } from "@/components/uploads/new-version-dialog";
import { ASSET_TABS, type AssetTab } from "@/lib/asset-version";
import { useCan } from "@/lib/can";
import { buildThreads } from "@/lib/comments";
import { hardError } from "@/lib/errors";
import { cn } from "@/lib/utils";
import { previousVersion } from "@/lib/version-checks";

/**
 * Die Asset-Seite, Inhalt zuerst (ADR 0029): oben der schlanke Kopf, links die Bühne (der Viewer mit seinen Werkzeugen
 * darüber) und die Versionsleiste darunter, rechts die Reiter **Details** (Beschreibung, Tags, im Spiel, Läufe,
 * Selbstprüfung, Metadaten, Dateien, ab Bearbeiter die Gast-Links), **Versionen** (Liste, Vergleich, Statusverlauf) und
 * **Kommentare**. Am Rechner füllt die Seite das Fenster: Die Bühne ist so hoch, wie neben Kopf und Leiste Platz ist, und
 * die Reiter scrollen in ihrer Spalte. Am Handy (unter `lg`) steht alles untereinander.
 *
 * Alle drei Reiter bleiben gerendert, die inaktiven nur verborgen: Ihre Tastenkürzel (`c` schreibt einen Kommentar, `j`
 * und `k` wechseln die Version) gelten aus jedem Reiter. Wer die Kommentare braucht (`c`, ein gesetzter Punkt, ein Klick
 * auf einen Marker), öffnet „Kommentare“ im selben Rendern, bevor der Fokus dorthin geht. Der Reiter steht in der Adresse
 * (`tab`, `onTabChange`); `thread` ist ein Thread, zu dem die Seite springt.
 *
 * `requested` ist die Version aus der Adresse; ohne sie gilt die aktuelle. Eine Datei, die auf die Seite gezogen oder
 * gewählt wird, wird nach Rückfrage nach einer Notiz eine neue Version; das braucht die Rolle Bearbeiter. Ohne sie bleibt
 * die Drop-Zone eingehängt (sonst öffnete der Browser die Datei), meldet aber nur, dass es nicht geht.
 */
export function AssetDetail({
  asset,
  requested,
  tab: urlTab = "details",
  thread,
  onTabChange,
}: {
  asset: Asset;
  requested?: number;
  tab?: AssetTab;
  thread?: string;
  onTabChange?: (tab: AssetTab) => void;
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const versions = useQuery(versionsQuery(asset.id));
  const number = requested ?? asset.currentVersion;
  const shown = versions.data?.find((version) => version.number === number);
  // Das Asset lädt beim Öffnen neu, die Liste der Versionen bleibt 30 s gültig: Hat jemand (Agent, CLI, eine andere Person)
  // inzwischen eine Version angelegt, kennt die Liste sie noch nicht, obwohl das Asset auf sie zeigt. Fehlt die gewünschte
  // Version in einer Liste, die älter ist als das Asset, lädt die Seite sie neu, statt „Version N gibt es nicht“ zu melden.
  // Scheitert das Neuladen, bleibt es bei der Meldung (kein Dauerlauf von Anfragen).
  const assetLoadedAt =
    queryClient.getQueryState(assetQuery(asset.projectSlug, asset.slug).queryKey)?.dataUpdatedAt ??
    0;
  const outdated =
    number !== null &&
    versions.data !== undefined &&
    !shown &&
    !versions.isError &&
    versions.dataUpdatedAt < assetLoadedAt;
  const { isFetching, refetch } = versions;
  useEffect(() => {
    if (outdated && !isFetching) void refetch();
  }, [outdated, isFetching, refetch]);
  const mayWrite = useCan(asset.projectSlug, "write");
  const color = useQuery(projectsQuery).data?.find((p) => p.slug === asset.projectSlug)?.color;
  const [newVersion, setNewVersion] = useState<File | null>(null);
  const pick = ([file]: File[]) => file && setNewVersion(file);

  // Der Reiter gilt sofort (ein Marker, der den Fokus zu seinem Thread holt, braucht ihn im selben Rendern); die Adresse
  // folgt einen Takt später. Der Router rendert beim Navigieren sofort; mitten in einer Berührung (ein Punkt im Bild am
  // Handy) nähme das Kommentar-Blatt den Fokus noch vor dem `mousedown`, das der Browser der Berührung nachschickt, und
  // verlöre ihn gleich wieder. Ändert sich die Adresse (Zurück, ein Link), folgt der Reiter ihr.
  const [tab, setTab] = useState(urlTab);
  useEffect(() => setTab(urlTab), [urlTab]);
  // Über einen Ref, damit `change` gleich bleibt: Es steckt im Kontext der Marker, den sonst jedes Rendern erneuerte.
  const url = useRef({ tab: urlTab, onTabChange });
  url.current = { tab: urlTab, onTabChange };
  const change = useCallback((next: AssetTab) => {
    setTab(next);
    if (next !== url.current.tab) setTimeout(() => url.current.onTabChange?.(next));
  }, []);
  const revealComments = useCallback(() => change("comments"), [change]);
  const stageSlot = useRef<HTMLDivElement>(null);
  const stageContent = useRef<HTMLDivElement>(null);
  useStageFit(stageSlot, stageContent);

  return (
    // Die Projektfarbe (`data-crate`, ADR 0029) für die gewählte Version in der Versionsleiste.
    // Am Rechner eine Spalte in Fensterhöhe (`min-h-full` des scrollenden `main`): Der Kopf nimmt seine Höhe, Bühne und
    // Reiter den Rest (#419).
    <div className="grid gap-4 lg:flex lg:min-h-full lg:flex-col" data-crate={color}>
      <FileDropZone
        single
        readOnly={!mayWrite}
        onFiles={pick}
        label={t("uploads.dropVersion", { asset: asset.name })}
      />
      {mayWrite && (
        <NewVersionDialog asset={asset} file={newVersion} onClose={() => setNewVersion(null)} />
      )}
      <AssetHeader asset={asset} version={shown} onUpload={pick} />
      {/* Viewer und Kommentare teilen die verorteten Kommentare (Marker, Punkt setzen, gewählter Thread). */}
      <PinsProvider asset={asset} shown={shown} onReveal={revealComments}>
        {/* Am Rechner füllt dieses Raster den Platz unter dem Kopf (`h-0 basis-0 grow`, nie aus dem Inhalt); links bekommt die
            Bühne, was neben Werkzeugleiste und Versionsleiste bleibt (`useStageFit`), rechts scrollen die Reiter. Die
            Mindesthöhe lässt ein sehr niedriges Fenster die Seite scrollen, statt die Bühne zu quetschen. */}
        <div className="grid gap-4 lg:h-0 lg:min-h-[26rem] lg:grow lg:basis-0 lg:grid-cols-[minmax(0,1fr)_380px] lg:grid-rows-[minmax(0,1fr)]">
          <div ref={stageSlot} className={cn("min-w-0", STAGE_SLOT)}>
            <div ref={stageContent} className="grid min-w-0 content-start gap-3">
              {versions.isPending || outdated ? (
                <LoadingState rows={1} rowClassName="aspect-video" />
              ) : hardError(versions) ? (
                <ErrorState error={versions.error} onRetry={() => versions.refetch()} />
              ) : shown ? (
                <SpriteEditProvider asset={asset} shown={shown}>
                  <OrientationEditProvider asset={asset} shown={shown}>
                    <Viewer asset={asset} version={shown} />
                  </OrientationEditProvider>
                </SpriteEditProvider>
              ) : number === null ? (
                <EmptyState
                  title={t("assetDetail.noVersions")}
                  hint={t("assetDetail.noVersionsHint")}
                />
              ) : (
                <EmptyState title={t("assetDetail.versionNotFound", { number })}>
                  {asset.currentVersion !== null && (
                    <Button asChild variant="outline">
                      <Link
                        to="/p/$project/a/$asset"
                        params={{ project: asset.projectSlug, asset: asset.slug }}
                        search={{ v: undefined }}
                      >
                        {t("assetDetail.showCurrent")}
                      </Link>
                    </Button>
                  )}
                </EmptyState>
              )}
              {versions.data && versions.data.length > 0 && (
                <VersionStrip
                  asset={asset}
                  versions={versions.data}
                  shown={shown?.number ?? null}
                  onUpload={pick}
                />
              )}
            </div>
          </div>
          <AssetTabs asset={asset} versions={versions.data} tab={tab} onChange={change}>
            {{
              details: (
                <>
                  <Panel title={t("assetPage.about")}>
                    <AssetDescription asset={asset} />
                    <AssetTags asset={asset} />
                  </Panel>
                  {/* Wo es im Spiel steht, je Verbraucher (ADR 0026); nie im Spiel nichts. */}
                  <InGamePanel asset={asset} />
                  {/* Die Sets, deren Ziel das Asset ist (ADR 0021); ohne Läufe nichts. */}
                  {asset.kind === "asset" && <RunsPanel asset={asset} />}
                  {shown && versions.data && (
                    <ChecksPanel
                      asset={asset}
                      version={shown}
                      previous={previousVersion(versions.data, shown.number)}
                    />
                  )}
                  {shown && <MetadataPanel version={shown} />}
                  {shown && <FilesPanel asset={asset} version={shown} />}
                  {/* Ab Bearbeiter, auch archiviert: Links ansehen und widerrufen. */}
                  {mayWrite && asset.kind === "asset" && <GuestLinksPanel asset={asset} />}
                </>
              ),
              versions: versions.data && versions.data.length > 0 && (
                <VersionList asset={asset} versions={versions.data} shown={shown?.number ?? null} />
              ),
              comments: shown && versions.data && (
                <CommentsPanel
                  asset={asset}
                  versions={versions.data}
                  shown={shown}
                  target={thread}
                  onReveal={revealComments}
                />
              ),
            }}
          </AssetTabs>
        </div>
      </PinsProvider>
    </div>
  );
}

/**
 * Die Reiter rechts neben der Bühne, mit der Zahl der Versionen und der offenen Threads. Alle Inhalte bleiben im Baum
 * (`forceMount`), die inaktiven sind verborgen (`display: none`, damit auch für Screenreader weg). Am Rechner füllen die
 * Reiter die Höhe der Zeile neben der Bühne und scrollen darin.
 */
function AssetTabs({
  asset,
  versions,
  tab,
  onChange,
  children,
}: {
  asset: Asset;
  versions?: readonly Version[];
  tab: AssetTab;
  onChange: (tab: AssetTab) => void;
  children: Record<AssetTab, ReactNode>;
}) {
  const { t } = useTranslation();
  // Erst mit den Versionen, wie Marker und Panel: Dann teilen sich alle eine Anfrage.
  const comments = useQuery({ ...commentsQuery(asset.id), enabled: !!versions?.length }).data;
  const open = buildThreads(comments ?? []).filter(
    (thread) => thread.root.state !== "resolved",
  ).length;
  const counts: Record<AssetTab, number | undefined> = {
    details: undefined,
    versions: versions?.length,
    comments: comments && open,
  };
  return (
    <Tabs.Root
      value={tab}
      onValueChange={(value) => onChange(ASSET_TABS.find((one) => one === value) ?? "details")}
      className="min-w-0 lg:relative"
    >
      <div className="grid min-w-0 gap-3 lg:absolute lg:inset-0 lg:grid-rows-[auto_minmax(0,1fr)]">
        <Tabs.List
          aria-label={t("assetPage.tabs.label")}
          className="flex gap-0.5 rounded-row bg-secondary p-1 dark:bg-background"
        >
          {ASSET_TABS.map((one) => (
            <Tabs.Trigger
              key={one}
              value={one}
              // Die Zahl steht im Namen getrennt vom Wort („Comments, 3“), nicht angeklebt.
              aria-label={
                counts[one] === undefined
                  ? undefined
                  : t("assetPage.tabs.count", {
                      label: t(`assetPage.tabs.${one}`),
                      count: counts[one],
                    })
              }
              className="inline-flex h-8 min-w-0 flex-1 items-center justify-center gap-1.5 rounded-button px-2 font-semibold text-muted-foreground text-sm outline-none hover:bg-card/60 hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring data-[state=active]:bg-card data-[state=active]:text-foreground data-[state=active]:shadow-edge max-lg:h-11"
            >
              {t(`assetPage.tabs.${one}`)}
              {counts[one] !== undefined && (
                <span className="rounded-full bg-secondary px-1.5 font-mono text-muted-foreground text-xs">
                  {counts[one]}
                </span>
              )}
            </Tabs.Trigger>
          ))}
        </Tabs.List>
        {/* Etwas Rand, damit Fokusringe der Inhalte am Rand des Scrollbereichs sichtbar bleiben. */}
        <div className="min-h-0 min-w-0 lg:-mx-1 lg:overflow-y-auto lg:px-1 lg:pb-1">
          {ASSET_TABS.map((one) => (
            // Ohne `tabIndex`: Jeder Inhalt hat eigene Bedienelemente. Mit dem Standard (0) nähme das Panel den Fokus bei
            // jedem Klick auf eine leere Stelle darin, auch auf das Tuch hinter dem Kommentar-Blatt am Handy.
            <Tabs.Content
              key={one}
              value={one}
              forceMount
              tabIndex={undefined}
              className="grid min-w-0 gap-4 data-[state=inactive]:hidden"
            >
              {children[one]}
            </Tabs.Content>
          ))}
        </div>
      </div>
    </Tabs.Root>
  );
}
