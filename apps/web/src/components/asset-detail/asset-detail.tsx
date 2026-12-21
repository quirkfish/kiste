import type { Asset, Version } from "@quirkfish/kiste-api";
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
 * The asset page, content first (ADR 0029): the slim header at the top, the stage on the left (the viewer with its tools
 * above) with the version strip below, and on the right the tabs **Details** (description, tags, in game, runs,
 * self-check, metadata, files, guest links from editor up), **Versions** (list, comparison, status history) and
 * **Comments**. On desktop the page fills the window: the stage is as tall as the space next to header and strip
 * allows, and the tabs scroll in their column. On phones (below `lg`) everything is stacked.
 *
 * All three tabs stay rendered, the inactive ones just hidden: their shortcuts (`c` writes a comment, `j` and `k` switch
 * the version) work from any tab. Whatever needs the comments (`c`, a placed pin, a click on a marker) opens "Comments"
 * in the same render before focus moves there. The tab is in the URL (`tab`, `onTabChange`); `thread` is a thread the
 * page jumps to.
 *
 * `requested` is the version from the URL; without it, the current one applies. A file dropped on or chosen for the
 * page becomes a new version after asking for a note; that needs the editor role. Without it the drop zone stays
 * mounted (otherwise the browser would open the file) but only reports that it is not allowed.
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
  // The asset reloads on open, while the version list stays valid for 30 s: if someone (agent, CLI, another person) has
  // since added a version, the list does not know it yet although the asset points to it. If the requested version is
  // missing from a list older than the asset, the page reloads the list instead of reporting "version N does not exist".
  // If reloading fails, the message stays (no endless request loop).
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

  // The tab applies immediately (a marker that pulls focus to its thread needs it in the same render); the URL follows
  // a tick later. The router renders immediately on navigation; in the middle of a touch (a pin on the image on a
  // phone) the comment sheet would take focus before the `mousedown` the browser sends after the touch, and lose it
  // again. When the URL changes (back, a link), the tab follows it.
  const [tab, setTab] = useState(urlTab);
  useEffect(() => setTab(urlTab), [urlTab]);
  // Via a ref so `change` stays stable: it is part of the markers' context, which every render would otherwise renew.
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
    // The project colour (`data-crate`, ADR 0029) for the selected version in the version strip.
    // On desktop a column of window height (`min-h-full` of the scrolling `main`): the header takes its height, stage and
    // tabs the rest.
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
      {/* Viewer and comments share the anchored comments (markers, placing a pin, selected thread). */}
      <PinsProvider asset={asset} shown={shown} onReveal={revealComments}>
        {/* On desktop this grid fills the space below the header (`h-0 basis-0 grow`, never from the content); on the left
            the stage gets what toolbar and version strip leave (`useStageFit`), on the right the tabs scroll. The
            minimum height lets a very low window scroll the page instead of squeezing the stage. */}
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
                  {/* Where it is in the game, per consumer (ADR 0026); nothing if never in game. */}
                  <InGamePanel asset={asset} />
                  {/* The sets targeting this asset (ADR 0021); nothing without runs. */}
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
                  {/* From editor up, also when archived: view and revoke links. */}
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
 * The tabs next to the stage, with the number of versions and open threads. All contents stay in the tree
 * (`forceMount`), the inactive ones are hidden (`display: none`, so screen readers skip them too). On desktop the tabs
 * fill the height of the row next to the stage and scroll inside it.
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
  // Only with the versions, like markers and panel: then they all share one request.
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
              // The number is separated from the word in the name ("Comments, 3"), not glued to it.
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
        {/* Some padding so focus rings of the content stay visible at the edge of the scroll area. */}
        <div className="min-h-0 min-w-0 lg:-mx-1 lg:overflow-y-auto lg:px-1 lg:pb-1">
          {ASSET_TABS.map((one) => (
            // No `tabIndex`: each content has its own controls. With the default (0) the panel would take focus on
            // every click on an empty spot in it, including the backdrop behind the comment sheet on phones.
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
