import type {
  Asset,
  Candidate,
  CandidateSet,
  CandidatesPromote,
  SetDecisionInput,
} from "@quirkfish/kiste-api";
import { useQuery } from "@tanstack/react-query";
import { Link, useRouter } from "@tanstack/react-router";
import { LayoutGridIcon, PlusIcon } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { candidateSetQuery, renditionsQuery, versionsQuery } from "@/api";
import { ProjectBackLink } from "@/components/asset-detail/asset-header";
import { AssetMenu } from "@/components/asset-detail/asset-menu";
import { AssetDescription, AssetName, AssetTitle } from "@/components/asset-detail/asset-title";
import { TrashNotice } from "@/components/asset-detail/trash-controls";
import { Filmstrip, type FilmstripItem } from "@/components/pass/filmstrip";
import { VariantPreview } from "@/components/pass/pass-asset";
import { RoleNotice } from "@/components/role-notice";
import { CandidateGrid } from "@/components/sets/candidate-grid";
import { CandidateView } from "@/components/sets/candidate-view";
import { DecidedBand } from "@/components/sets/decided-band";
import { holdAction, useHeldActions } from "@/components/sets/held";
import { NoneDialog, type NoneInput } from "@/components/sets/none-dialog";
import { OriginTrail } from "@/components/sets/origin-trail";
import { RawBadge } from "@/components/sets/raw-badge";
import { useShortcuts } from "@/components/shortcuts";
import { PlayAllProvider } from "@/components/sprite/sprite-canvas";
import { PlayAllToggle } from "@/components/sprite/sprite-thumb";
import { EmptyState, ErrorState, LoadingState } from "@/components/states";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Stage } from "@/components/ui/stage";
import { PHONE_VERDICT_KEY, SHORT_PHONE_BAR, VerdictKey } from "@/components/ui/verdict-key";
import { isAudio, toggleAudioIn } from "@/lib/audio";
import { useCan } from "@/lib/can";
import {
  adjacent,
  type CandidateSearch,
  type CandidateSearchPatch,
  type CandidateState,
  candidateLabel,
  candidateState,
  canKeep,
  canTake,
  changeCandidateSearch,
  cursorIndex,
  FILL_TILES,
  firstClickOnly,
  keepName,
  TILE_SIZES,
  type TileSize,
  tileSizeOf,
} from "@/lib/candidates";
import { hardError } from "@/lib/errors";
import { type HeldKind, keepingNumbers } from "@/lib/held-actions";
import { useWide } from "@/lib/hooks";
import { versionSheet } from "@/lib/sprite-sheet";
import { cn } from "@/lib/utils";

/** The set's badges: "Candidate set", for a raw set (`raw`, ADR 0021) "Raw material", plus "Archived" or "Trash". */
function SetBadges({ set, raw, className }: { set: Asset; raw: boolean; className?: string }) {
  const { t } = useTranslation();
  return (
    <div className={cn("flex flex-wrap items-center gap-1.5", className)}>
      <Badge className="gap-1 bg-violet-100 text-violet-900 dark:bg-violet-500/20 dark:text-violet-200">
        <LayoutGridIcon className="size-3" aria-hidden />
        {t("sets.kind")}
      </Badge>
      {raw && <RawBadge />}
      {set.deletedAt ? (
        <Badge className="bg-destructive/10 text-destructive">{t("trash.badge")}</Badge>
      ) : (
        set.archivedAt && <Badge>{t("assets.archived")}</Badge>
      )}
    </div>
  );
}

/**
 * Header of a set's page, like an asset's: back to the project; name and description can be edited in place
 * (`AssetTitle`); move, archive and trash are in the asset page's "…" menu (`AssetMenu`, which gates by role); below
 * that the badges (`SetBadges`), a short notice for a raw set, and the role notice for viewers and commenters.
 *
 * `compact` (the large view on desktop): one row like the asset page's header (back, name at most one line, badges,
 * menu); description and notice then go in the right column (`SetFacts`) so the stage has room.
 */
function SetHeader({ set, raw, compact }: { set: Asset; raw: boolean; compact: boolean }) {
  const { t } = useTranslation();
  return (
    <>
      {compact ? (
        <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2">
          <ProjectBackLink project={set.projectSlug} />
          {/* A long name is truncated (in full in `title`); the badges stay on the same row. */}
          <div className="flex min-w-0 flex-1 basis-72 items-center gap-x-3">
            <AssetName asset={set} className="truncate text-xl" />
            <SetBadges set={set} raw={raw} className="shrink-0 flex-nowrap" />
          </div>
          <AssetMenu asset={set} />
        </div>
      ) : (
        <>
          <ProjectBackLink project={set.projectSlug} />
          <div className="flex flex-wrap items-start gap-x-4 gap-y-2">
            <AssetTitle asset={set} />
            <div className="flex flex-wrap items-center gap-2">
              <AssetMenu asset={set} />
            </div>
          </div>
          <SetBadges set={set} raw={raw} />
          {raw && <p className="text-muted-foreground text-sm">{t("sets.raw.hint")}</p>}
        </>
      )}
      <TrashNotice asset={set} />
      <RoleNotice project={set.projectSlug} />
    </>
  );
}

/**
 * The set's details in the large view on desktop, at the top of the right column instead of above the stage: the
 * "Decided" band first (visible on load, even above a long description), then the description (editable), the raw
 * material notice and the provenance.
 */
function SetFacts({ set, raw, data }: { set: Asset; raw: boolean; data: CandidateSet }) {
  const { t } = useTranslation();
  return (
    <section aria-label={t("sets.facts")} className="grid min-w-0 gap-2">
      {/* The band first: the decision is visible on load, even above a long description. */}
      {data.decision && <DecidedBand decision={data.decision} pick={data.pick} raw={raw} />}
      <AssetDescription asset={set} />
      {raw && <p className="text-muted-foreground text-sm">{t("sets.raw.hint")}</p>}
      <OriginTrail set={set} direct={data.derivedFrom} />
    </section>
  );
}

/** The verdict keys: on one row on desktop, on phones as in the pass (`PHONE_VERDICT_KEY`). */
const VERDICT_KEY = PHONE_VERDICT_KEY;

/**
 * The decision bar (ADR 0020, ADR 0021; ADR 0029, section 5): `film` at the top (the filmstrip in the large view),
 * below it on the left the pick ("Pick: #3 · Agent's favorite", without a pick a sentence saying so), on the right the
 * shell's verdict keys in the order of the pass: **Looks good** (`p`) if there is a pick, on the shown candidate
 * **Take** (`n`) and **+ Keep** (`b`), finally **None fits …** (`x`, a small dialog). Looks good only confirms the shown
 * pick (`makeCurrent: false`); the target's current version stays as it is, even if the agent has uploaded newer ones
 * meanwhile, and it sends the shown pick's number even if the agent has set a different favorite meanwhile. The second
 * click of a double click on Looks good or Take does not count (`firstClickOnly`).
 *
 * It sticks to the bottom edge in both views: on desktop as a card (in the large view across the full width below the
 * stage and right column so pick and keys fit on one row; if header, stage and bar overflow a very short window, it
 * keeps the keys in view), on phones across the full width, padded around the home indicator. In landscape with little
 * height and a filmstrip, only the row of keys sticks (`SHORT_PHONE_BAR`); the strip flows right below the stage
 * (`order`, see `CandidateView`).
 */
function SetBar({
  pick,
  favorite,
  film,
  shown,
  className,
  onPass,
  onNone,
}: {
  pick: number | null;
  favorite: number | null;
  film?: ReactNode;
  /** The shown candidate with Take and Keep where they apply (in the large view, only with `write`). */
  shown?: { candidate: Candidate; state: CandidateState; onTake: () => void; onKeep: () => void };
  className?: string;
  onPass?: () => void;
  onNone?: () => void;
}) {
  const { t } = useTranslation();
  const take = shown && canTake(shown.state);
  const keep = shown && canKeep(shown.state);
  return (
    <section
      aria-label={t("sets.bar.label")}
      data-slot="set-bar"
      className={cn(
        "z-10 grid min-w-0 grid-cols-[minmax(0,1fr)] gap-3",
        "lg:sticky lg:bottom-2 lg:rounded-panel lg:border lg:bg-card lg:p-2 lg:shadow-edge",
        "max-lg:sticky max-lg:-bottom-[max(1rem,env(safe-area-inset-bottom))] max-lg:-mx-4 max-lg:-mb-[max(1rem,env(safe-area-inset-bottom))] max-lg:gap-2 max-lg:border-t max-lg:bg-card max-lg:px-4 max-lg:pt-2.5 max-lg:pb-[max(0.875rem,env(safe-area-inset-bottom))]",
        film && "max-lg:[@media(max-height:30rem)]:contents",
        className,
      )}
    >
      {film}
      {(onPass || onNone || take || keep) && (
        <div
          className={cn(
            "flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2 max-lg:gap-2",
            film && [SHORT_PHONE_BAR, "max-lg:[@media(max-height:30rem)]:order-2"],
          )}
        >
          <p className="min-w-0 flex-1 px-1 text-[13.5px] max-lg:basis-full max-lg:text-xs [@media(max-height:30rem)]:hidden">
            {pick === null ? (
              <span className="text-muted-foreground">{t("sets.bar.noPick")}</span>
            ) : (
              <>
                <b className="mono">{t("sets.bar.pick", { number: pick })}</b>
                {pick === favorite && (
                  <span className="text-muted-foreground"> · {t("sets.badge.favorite")}</span>
                )}
              </>
            )}
          </p>
          <div className="flex flex-wrap items-center justify-end gap-2 max-lg:w-full max-lg:flex-nowrap">
            {pick !== null && onPass && (
              <VerdictKey
                verdict="pass"
                shortcut="P"
                className={cn(VERDICT_KEY, "lg:min-w-40")}
                onClick={firstClickOnly(onPass)}
              >
                {t("sets.action.pass")}
              </VerdictKey>
            )}
            {shown && take && (
              <VerdictKey
                verdict="other"
                shortcut="N"
                aria-label={t("sets.action.takeLabel", { number: shown.candidate.number })}
                className={VERDICT_KEY}
                onClick={firstClickOnly(shown.onTake)}
              >
                {t("sets.action.take")}
              </VerdictKey>
            )}
            {shown && keep && (
              <VerdictKey
                verdict="other"
                icon={PlusIcon}
                shortcut="B"
                aria-label={t("sets.action.keepLabel", { number: shown.candidate.number })}
                className={VERDICT_KEY}
                onClick={shown.onKeep}
              >
                {t("sets.action.keep")}
              </VerdictKey>
            )}
            {onNone && (
              <VerdictKey verdict="none" shortcut="X" className={VERDICT_KEY} onClick={onNone}>
                {t("sets.action.none")}
              </VerdictKey>
            )}
          </div>
        </div>
      )}
    </section>
  );
}

/** The thumbnail of "Before" (the target's current version) for the filmstrip. */
function useBeforeThumbnail(target: { id: string } | null, number: number | undefined) {
  const renditions = useQuery({
    ...renditionsQuery(target?.id ?? "", number ?? 0),
    enabled: target !== null && number !== undefined,
  });
  return renditions.data?.items.find((r) => r.kind === "thumb-256")?.sha256 ?? null;
}

/**
 * The view of a candidate set (ADR 0020, ADR 0021) on the set's page, on the stage (ADR 0029, section 5).
 * Without `search.c` the **contact sheet**: the candidates as tiles on the stage (up to six fill the width, beyond that
 * selectable tile sizes) with file name and badges (agent's favorite, picked, kept), per tile **Take** (makes the
 * candidate's version the target's current one, `makeCurrent: true`; on the pick only if its version is no longer
 * current) and **+ Keep**, below that the bar with **Looks good** (confirms the pick without changing the current
 * version) and **None fits …**. With `search.c` the **large view** of a candidate (`CandidateView`) with the filmstrip
 * that selects the candidate (agent's favorite with a yellow badge, the shown one with a white outline), led by
 * "Before" when the target has a version: that puts the target's current version next to the candidate (the slider for
 * images, otherwise "Before" alone on the stage). Below, the same verdict keys, plus Take and Keep for the shown
 * candidate. A decided set shows a slim band at the top (in the large view on desktop to the right of the stage,
 * `SetFacts`); all actions remain. In a raw set (`raw`, ADR 0021) Take only makes an unbuilt candidate the pick without
 * changing the target: header, band and notice say so, and an unbuilt pick has no Take. The `search` state belongs to
 * the URL; whether "Before" is shown does not (it only applies to the candidate it was chosen on).
 *
 * Every action is held for 5 s (`held`) with a notice "… · Undo"; `returnTo` is the URL "Undo" leads back to. After
 * every action you stay in the set; once a decision has arrived, the band shows it (ADR 0021). The start page hides
 * sets with a held decision from "Questions for you".
 *
 * Keyboard (`useShortcuts`): ←/→ previous and next candidate, Enter opens the large view, Esc goes back, `n` takes the
 * highlighted (or shown) candidate, `b` keeps it, `p` is Looks good, `x` opens None fits, on the page `k` plays audio;
 * in the large view `1`–`9` pick a candidate and `v` toggles "Before". Without `write` in the project there are no
 * actions, only the badges and the filmstrip.
 */
export function SetView({
  set,
  search,
  onSearchChange,
  returnTo,
}: {
  set: Asset;
  search: CandidateSearch;
  onSearchChange: (search: CandidateSearch, options?: { replace?: boolean }) => void;
  /** The URL "Undo" leads to (this set). */
  returnTo: () => string;
}) {
  const { t } = useTranslation();
  const mayWrite = useCan(set.projectSlug, "write");
  const wide = useWide();
  const detail = useQuery(candidateSetQuery(set.id));
  const keeping = keepingNumbers(useHeldActions(), set.id);
  // Number of the highlighted tile in the grid; without a value, the first.
  const [cursor, setCursor] = useState(search.c);
  const [noneOpen, setNoneOpen] = useState(false);
  const [announcement, setAnnouncement] = useState("");
  // "Play all": start time of the shared clock of the sprite tiles, otherwise `null`.
  const [playAll, setPlayAll] = useState<number | null>(null);
  // "Before" applies to the candidate it was chosen on: paging on shows the candidate again.
  const [beforeFor, setBeforeFor] = useState<number>();
  const router = useRouter();
  // If this view opened the large view from the grid, the grid is directly below it in the history.
  const openedFromGrid = useRef(false);
  const previousC = useRef(search.c);
  // When the view switches, the element that had focus disappears: the new view takes it. This applies only to the
  // switch itself; `previousC` is updated after rendering. Opening the URL directly sets no focus.
  const enteringSingle = search.c !== undefined && previousC.current === undefined;
  const returningToGrid = search.c === undefined && previousC.current !== undefined;

  useEffect(() => {
    // Whoever opens a candidate or pages through them finds it again in the grid on returning.
    if (search.c !== undefined) setCursor(search.c);
    if (search.c === undefined) openedFromGrid.current = false;
    else if (previousC.current === undefined) openedFromGrid.current = true;
    previousC.current = search.c;
  }, [search.c]);

  const change = (patch: CandidateSearchPatch, replace = false) =>
    onSearchChange(changeCandidateSearch(search, patch), { replace });

  const data = detail.data;
  const all = data?.candidates ?? [];
  const pick = data?.pick ?? null;
  const favorite = data?.favorite ?? null;
  const target = data?.target ?? null;
  const raw = data?.raw ?? false;
  const choices = {
    pick,
    favorite,
    decision: data?.decision ?? null,
    target,
    raw,
  };
  const stateOf = (candidate: Candidate) => candidateState(choices, candidate, keeping);
  const agent = data?.creator?.name ?? t("sets.agent");
  const byNumber = new Map(all.map((candidate) => [candidate.number, candidate]));
  const inSingle = search.c !== undefined;
  const single = search.c === undefined ? undefined : byNumber.get(search.c);
  // The large view on desktop has a slim header; the set's details then sit next to the stage.
  // Without a shown candidate (unknown number, error) there is no right column: then the full header.
  const compact = inSingle && wide && (single !== undefined || detail.isPending);
  const highlighted = all[cursorIndex(all, cursor)];
  // The keys act on this candidate.
  const active = inSingle ? single : highlighted;
  const activeState = active && stateOf(active);

  // "Before": the target's current version, loaded only in the large view.
  const beforeNumber = target?.currentVersion ?? undefined;
  const targetVersions = useQuery({
    ...versionsQuery(target?.id ?? ""),
    enabled: single !== undefined && target !== null && beforeNumber !== undefined,
  });
  const beforeVersion =
    single && beforeNumber !== undefined
      ? targetVersions.data?.find((version) => version.number === beforeNumber)
      : undefined;
  const beforeThumbnail = useBeforeThumbnail(beforeVersion ? target : null, beforeVersion?.number);
  const beforeName = beforeVersion && t("sets.before.label", { version: beforeVersion.number });
  const showingBefore =
    single !== undefined && beforeVersion !== undefined && beforeFor === single.number;
  const before =
    showingBefore && target && beforeVersion && beforeName
      ? { target: { id: target.id, name: target.name }, version: beforeVersion, name: beforeName }
      : undefined;
  function toggleBefore() {
    if (!single || !beforeName) return;
    setBeforeFor(showingBefore ? undefined : single.number);
    setAnnouncement(
      showingBefore
        ? t("sets.single.title", { number: single.number, total: all.length })
        : beforeName,
    );
  }

  /** In the large view, to another candidate (replaces the history entry). */
  function show(candidate: Candidate) {
    setBeforeFor(undefined);
    change({ c: candidate.number }, true);
    setAnnouncement(t("sets.single.title", { number: candidate.number, total: all.length }));
  }

  function step(direction: 1 | -1) {
    if (!active) return;
    const next = adjacent(all, active.number, direction);
    if (!next) return;
    if (inSingle) show(next);
    else {
      setCursor(next.number);
      setAnnouncement(candidateLabel(t, next, stateOf(next)));
    }
  }

  // Back to the grid. If the large view was opened from the grid, this is one step back in the history, so Enter and
  // Esc do not pile up entries. A URL with `?c=` and no grid below it (link, reload) is replaced.
  function back() {
    setCursor(search.c);
    if (openedFromGrid.current) router.history.back();
    else change({ c: undefined }, true);
  }

  /**
   * Holds an action back (5 s, with "Undo"). A second decision while the first is pending (double click, change of
   * mind) replaces it (`holdAction`).
   */
  function hold(kind: HeldKind, body: SetDecisionInput | CandidatesPromote, number?: number) {
    holdAction({
      kind,
      target: {
        kind: "set",
        id: set.id,
        projectSlug: set.projectSlug,
        slug: set.slug,
        name: set.name,
      },
      number,
      body,
      from: returnTo(),
    });
  }
  // Take makes the candidate's version the target's current one; Looks good only confirms the pick (ADR 0021).
  const take = (candidate: Candidate) =>
    hold("take", { kind: "picked", number: candidate.number, makeCurrent: true }, candidate.number);
  const keep = (candidate: Candidate) =>
    hold(
      "keep",
      { ids: [candidate.id], target: { kind: "new-asset", name: keepName(candidate) } },
      candidate.number,
    );
  const pass = () =>
    pick !== null && hold("pass", { kind: "picked", number: pick, makeCurrent: false }, pick);
  function none(input: NoneInput) {
    setNoneOpen(false);
    hold("none", { kind: "none", ...input });
  }

  // In the large view `1`–`9` pick the candidate with that number, as in the filmstrip.
  const numbered = single ? all.filter((c) => c.number >= 1 && c.number <= 9) : [];

  useShortcuts([
    ...(inSingle ? [{ key: "Escape", description: "sets.shortcuts.back", handler: back }] : []),
    ...numbered.map((candidate) => ({
      key: String(candidate.number),
      description: "sets.shortcuts.choose",
      handler: () => show(candidate),
    })),
    ...(beforeVersion
      ? [{ key: "v", description: "sets.shortcuts.before", handler: toggleBefore }]
      : []),
    ...(active
      ? [
          { key: "ArrowLeft", description: "sets.shortcuts.previous", handler: () => step(-1) },
          { key: "ArrowRight", description: "sets.shortcuts.next", handler: () => step(1) },
          ...(isAudio(set, active)
            ? [
                {
                  key: "k",
                  description: "sets.shortcuts.play",
                  // The tile's play button or the large view's player: only one playback runs at a time.
                  handler: () =>
                    toggleAudioIn(
                      document.querySelector(
                        inSingle
                          ? '[data-slot="candidate-view"]'
                          : `li[data-number="${active.number}"]`,
                      ),
                    ),
                },
              ]
            : []),
          ...(inSingle
            ? []
            : [
                {
                  key: "Enter",
                  description: "sets.shortcuts.open",
                  handler: () => {
                    change({ c: active.number });
                    // Focus moves to the large view's heading (`CandidateView`); the change is announced.
                    setAnnouncement(
                      t("sets.single.title", { number: active.number, total: all.length }),
                    );
                  },
                },
              ]),
          ...(mayWrite && activeState && canTake(activeState)
            ? [{ key: "n", description: "sets.shortcuts.take", handler: () => take(active) }]
            : []),
          ...(mayWrite && activeState && canKeep(activeState)
            ? [{ key: "b", description: "sets.shortcuts.keep", handler: () => keep(active) }]
            : []),
        ]
      : []),
    ...(mayWrite && all.length > 0
      ? [
          ...(pick !== null
            ? [{ key: "p", description: "sets.shortcuts.pass", handler: pass }]
            : []),
          { key: "x", description: "sets.shortcuts.none", handler: () => setNoneOpen(true) },
        ]
      : []),
  ]);

  const sizeOptions = TILE_SIZES.map((size) => ({
    value: size,
    title: t(`sets.size.${size}`),
    label: (
      <>
        <span aria-hidden>{size.toUpperCase()}</span>
        <span className="sr-only">{t(`sets.size.${size}`)}</span>
      </>
    ),
  }));
  const overview = { ...search, c: undefined };
  const fill = all.length <= FILL_TILES;
  const decide = mayWrite && all.length > 0;

  // The large view's filmstrip: "Before" (if the target has a version), then the candidates. "Before" shows its key
  // `V`; on this page `B` is "+ Keep" (in the pass `B` is Before).
  const film: FilmstripItem[] = single
    ? [
        ...(beforeVersion && beforeName && target
          ? [
              {
                id: "before",
                number: "V",
                caption: `v${beforeVersion.number}`,
                name: t("sets.before.name", { before: beforeName, target: target.name }),
                keys: "v",
                selected: showingBefore,
                preview: (
                  <VariantPreview
                    type={set.type}
                    assetId={target.id}
                    number={beforeVersion.number}
                    thumbnail={beforeThumbnail}
                  />
                ),
              },
            ]
          : []),
        ...all.map((candidate) => ({
          id: String(candidate.number),
          number: String(candidate.number),
          name: candidateLabel(t, candidate, stateOf(candidate)),
          favorite: candidate.number === favorite,
          selected: !showingBefore && candidate.number === single.number,
          keys: candidate.number <= 9 ? String(candidate.number) : undefined,
          preview: (
            <VariantPreview
              type={set.type}
              assetId={set.id}
              number={candidate.number}
              thumbnail={candidate.thumbnailSha256}
            />
          ),
        })),
      ]
    : [];
  function select(id: string) {
    if (id === "before") toggleBefore();
    else {
      const candidate = byNumber.get(Number(id));
      if (candidate) show(candidate);
    }
  }

  return (
    // A column that fills the area: the bar sits at the bottom even when there is little to see.
    <div className="flex min-h-full flex-1 flex-col gap-4">
      <header className="grid min-w-0 gap-2">
        <SetHeader set={set} raw={raw} compact={compact} />
        {data && !compact && (
          <>
            <OriginTrail set={set} direct={data.derivedFrom} />
            {data.decision && <DecidedBand decision={data.decision} pick={pick} raw={raw} />}
          </>
        )}
      </header>
      <p role="status" data-slot="announcement" className="sr-only">
        {announcement}
      </p>
      {detail.isPending ? (
        <LoadingState rows={6} className="grid-cols-2 sm:grid-cols-4" rowClassName="h-32" />
      ) : hardError(detail) ? (
        <ErrorState error={detail.error} onRetry={() => detail.refetch()} />
      ) : inSingle ? (
        single ? (
          <CandidateView
            set={set}
            candidate={single}
            candidates={all}
            state={stateOf(single)}
            target={target?.ref ?? null}
            before={before}
            focusHeading={enteringSingle}
            onBack={back}
            facts={compact && data ? <SetFacts set={set} raw={raw} data={data} /> : undefined}
            bar={
              <SetBar
                className="max-lg:order-last lg:col-span-2"
                pick={pick}
                favorite={favorite}
                film={<Filmstrip label={t("sets.film")} items={film} onSelect={select} />}
                shown={
                  mayWrite
                    ? {
                        candidate: single,
                        state: stateOf(single),
                        onTake: () => take(single),
                        onKeep: () => keep(single),
                      }
                    : undefined
                }
                onPass={decide ? pass : undefined}
                onNone={decide ? () => setNoneOpen(true) : undefined}
              />
            }
          />
        ) : (
          <EmptyState title={t("sets.single.notFound", { number: search.c })}>
            <Button asChild variant="outline">
              <Link
                to="/p/$project/sets/$set"
                params={{ project: set.projectSlug, set: set.slug }}
                search={overview}
                replace
              >
                {t("sets.single.back")}
              </Link>
            </Button>
          </EmptyState>
        )
      ) : all.length === 0 ? (
        <EmptyState title={t("sets.noCandidates")} />
      ) : (
        <>
          {(!fill || all.some((candidate) => versionSheet(candidate))) && (
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
              {!fill && (
                <SegmentedControl<TileSize>
                  label={t("sets.size.label")}
                  className="max-sm:hidden"
                  options={sizeOptions}
                  value={tileSizeOf(search)}
                  onChange={(size) => change({ size }, true)}
                />
              )}
              {all.some((candidate) => versionSheet(candidate)) && (
                <PlayAllToggle epoch={playAll} onChange={setPlayAll} />
              )}
            </div>
          )}
          {/* The contact sheet on the stage (ADR 0029, section 5): tiles, badges and buttons in their dark tokens. */}
          <Stage className="p-3 max-lg:rounded-panel max-lg:p-2">
            <PlayAllProvider value={playAll}>
              <CandidateGrid
                set={set}
                candidates={all}
                stateOf={stateOf}
                target={target?.ref ?? null}
                search={overview}
                size={fill ? "fill" : tileSizeOf(search)}
                cursor={highlighted?.number}
                animateCursor={cursor !== undefined}
                actions={mayWrite}
                focusCursor={returningToGrid}
                onCursor={setCursor}
                onTake={take}
                onKeep={keep}
              />
            </PlayAllProvider>
          </Stage>
          {decide && (
            <SetBar
              className="mt-auto"
              pick={pick}
              favorite={favorite}
              onPass={pass}
              onNone={() => setNoneOpen(true)}
            />
          )}
        </>
      )}
      <p className="hidden text-muted-foreground text-xs lg:block">
        <kbd className="rounded border bg-secondary px-1 font-mono">?</kbd> {t("shortcuts.hint")}
      </p>
      {mayWrite && (
        <NoneDialog
          open={noneOpen}
          onOpenChange={setNoneOpen}
          agent={agent}
          pick={pick}
          onSubmit={none}
        />
      )}
    </div>
  );
}
