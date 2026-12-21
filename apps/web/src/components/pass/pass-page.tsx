import type { Project } from "@quirkfish/kiste-api";
import { useQuery } from "@tanstack/react-query";
import { Link, useRouter } from "@tanstack/react-router";
import { ArrowLeftIcon, CircleHelpIcon } from "lucide-react";
import {
  type MouseEvent,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import { passSinceQuery, passSnapshotQuery } from "@/api";
import { MarkSeen } from "@/components/cast/cast-list";
import { judgedAssetIds, useVerdicts } from "@/components/cast/verdicts";
import { Crate } from "@/components/crate";
import { PassAsset } from "@/components/pass/pass-asset";
import { ProgressStrip } from "@/components/pass/progress-strip";
import { heldActions, useHeldActions } from "@/components/sets/held";
import { useOpenShortcutHelp, useShortcuts } from "@/components/shortcuts";
import { EmptyState, ErrorState, LoadingState } from "@/components/states";
import { Button } from "@/components/ui/button";
import { useCan } from "@/lib/can";
import type { CastEntry } from "@/lib/cast";
import { hardError } from "@/lib/errors";
import { seenProjectSlugs } from "@/lib/held-actions";
import {
  isJudged,
  nextOpen,
  PASS_TIMING,
  type PassMark,
  type PassMarks,
  type PassSearch,
  passOrder,
  passSummary,
  reconcileMarks,
  startIndex,
  verdictMarkKind,
} from "@/lib/pass";
import { HELP_KEY } from "@/lib/shortcuts";

/**
 * The end of the pass (reachable at any time, ADR 0025, addendum): what was decided (confirmed, re-picked, none fit,
 * commented), what was not judged, which of it goes to the agent, "Mark rest as seen" (the same held mark as
 * "All seen" on the project page, up to the snapshot's `asOf`) and "To project page". The count on "Mark rest as seen"
 * is the number of snapshot entries without a verdict (`rest`, all types): exactly those are marked by
 * `until = asOf`. Anything new since then stays new; one sentence says so.
 */
function PassEnd({
  project,
  entries,
  rest,
  marks,
  asOf,
  type,
  focus,
}: {
  project: Project;
  entries: readonly CastEntry[];
  /** The snapshot entries without a verdict, including those of other types. */
  rest: number;
  marks: PassMarks;
  asOf: string;
  type: PassSearch["type"];
  /** On arrival focus goes to the heading. */
  focus: boolean;
}) {
  const { t } = useTranslation();
  const router = useRouter();
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (focus) heading.current?.focus({ preventScroll: true });
  }, [focus]);
  const since = useQuery(passSinceQuery(project.slug, asOf)).data ?? 0;
  const { counts, toAgent, judged, unjudged } = passSummary(entries, marks);
  const pickOf = (entry: CastEntry) => entry.currentRun?.pick ?? null;
  return (
    <section aria-labelledby="pass-end" className="grid gap-3">
      <h1 ref={heading} id="pass-end" tabIndex={-1} className="font-semibold text-2xl outline-none">
        {t("pass.end.title", { count: judged })}
      </h1>
      <p>{t("pass.end.counts", counts)}</p>
      {unjudged > 0 && <p>{t("pass.end.unjudged", { count: unjudged })}</p>}
      {toAgent.length > 0 ? (
        <>
          <p className="text-muted-foreground">{t("pass.end.toAgent")}</p>
          <ul data-slot="pass-to-agent" className="grid list-disc gap-1.5 pl-5">
            {toAgent.map(({ entry, mark }) => {
              const pick = pickOf(entry);
              return (
                <li key={entry.assetId}>
                  <b>{entry.name}:</b>{" "}
                  {mark.verdict === "repicked"
                    ? pick !== null
                      ? t("pass.end.repicked", { number: mark.number, pick })
                      : t("pass.end.repickedPlain", { number: mark.number })
                    : t(`pass.end.${mark.verdict}`)}
                </li>
              );
            })}
          </ul>
        </>
      ) : (
        <p className="text-muted-foreground">{t("pass.end.nothingToAgent")}</p>
      )}
      <div className="mt-2 flex flex-wrap gap-2">
        <Button asChild>
          <Link to="/p/$project" params={{ project: project.slug }} search={{ type }}>
            {t("pass.toProject")}
          </Link>
        </Button>
        <MarkSeen
          project={project.slug}
          name={project.name}
          asOf={asOf}
          count={rest}
          label="pass.end.markSeen"
          pin={() => router.state.location.href}
        />
      </div>
      {since > 0 && (
        <p className="text-muted-foreground">{t("pass.end.since", { count: since })}</p>
      )}
    </section>
  );
}

/** Spacing between the last notice and whatever is below it. */
const NOTICE_GAP = 8;

/**
 * How much space the page `page` must keep free at the top so the verdict notices (fixed at the top edge, `HeldNotices`)
 * cover neither the name nor the summary: from their start (as without scrolling) to below the last notice. There can
 * be several (every failed one with its error line plus the latest), and they wrap on phones; hence measured rather
 * than estimated: after every change of the actions (`held`), of the notices' size and of the window.
 */
function useNoticeRoom(page: HTMLElement | null, held: unknown) {
  const [room, setRoom] = useState(0);
  const measure = useCallback(() => {
    if (!page) return;
    const notices = document.querySelector("[data-slot=held-notices]");
    if (!notices || notices.childElementCount === 0) {
      setRoom(0);
      return;
    }
    const bottom = notices.getBoundingClientRect().bottom;
    const top = page.getBoundingClientRect().top + (page.closest("main")?.scrollTop ?? 0);
    setRoom(Math.max(0, Math.ceil(bottom + NOTICE_GAP - top)));
  }, [page]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `held` changes the notices; their DOM is measured
  useLayoutEffect(measure, [measure, held]);
  useEffect(() => {
    const notices = document.querySelector("[data-slot=held-notices]");
    if (!notices) return;
    const observer = new ResizeObserver(measure);
    observer.observe(notices);
    window.addEventListener("resize", measure);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [measure]);
  return room;
}

/**
 * The pass (ADR 0025, section 4). It works on a snapshot of the new entries taken on open (`passSnapshotQuery`,
 * without the assets with a pending verdict): order and "3 of 8" stay fixed even when judged entries leave the
 * server's list. The position is in `?at=` (`onAt` replaces the URL); if a different one comes from outside (Undo leads
 * back to the verdict's position), the pass jumps there.
 *
 * After a verdict the next asset without a verdict follows without waiting for the 5 s hold; its audio plays
 * immediately once there was a gesture on this page (key or click). When all have one, the summary comes. It is
 * reachable at any time too (ADR 0025, addendum): `→` after the last asset and "End pass"; `←` leads from the end to the
 * last asset, `→` to the first. Reaching the end sends nothing and discards nothing. `Esc` leads to the project page.
 */
export function PassPage({
  project,
  search,
  onAt,
}: {
  project: Project;
  search: PassSearch;
  onAt: (at: string) => void;
}) {
  const { t } = useTranslation();
  const router = useRouter();
  const openHelp = useOpenShortcutHelp();
  const held = useHeldActions();
  const [page, setPage] = useState<HTMLDivElement | null>(null);
  const noticeRoom = useNoticeRoom(page, held);
  const mayWrite = useCan(project.slug, "write");
  const mayComment = useCan(project.slug, "comment");
  // Every open takes its own snapshot; whatever is already being judged (or seen) on open does not belong in it.
  const [opened] = useState(() => {
    const actions = heldActions.getSnapshot();
    return {
      at: Date.now(),
      judged: judgedAssetIds(actions),
      seen: seenProjectSlugs(actions).has(project.slug),
    };
  });
  const snapshot = useQuery(passSnapshotQuery(project.slug, opened.at));
  // The snapshot without what was already judged on open, all types (for "Mark rest as seen"); the pass only goes
  // through those of the type.
  const open = useMemo(
    () =>
      snapshot.data &&
      (opened.seen ? [] : snapshot.data.items.filter((entry) => !opened.judged.has(entry.assetId))),
    [snapshot.data, opened],
  );
  const entries = useMemo(
    () =>
      open &&
      passOrder(
        open.filter((entry) => search.type === undefined || entry.type === search.type),
        (type) => t(`assets.type.${type}`),
      ),
    [open, search.type, t],
  );

  const [marks, setMarks] = useState<PassMarks>(() => new Map());
  // The latest state for callbacks that arrive later (a comment after the server's response): they must not overwrite
  // what the sync has changed meanwhile.
  const marksRef = useRef(marks);
  const putMarks = (next: PassMarks) => {
    marksRef.current = next;
    setMarks(next);
  };

  /**
   * The mark of the verdict just given (ADR 0029, section 5): it is drawn on the judged asset
   * (`PASS_TIMING.markDrawMs`), then the pass moves on, and the mark leaves with the asset. A mark of the previous asset
   * never sits over the next one. Paging, Undo and the end remove it immediately.
   */
  const [drawing, setDrawing] = useState<{ id: number; assetId: string; kind: "ring" | "cross" }>();
  const draws = useRef(0);
  /** On to the next open asset after the current one, or to the end if there is none; from the latest verdict state. */
  const advanceRef = useRef(() => {});
  useEffect(() => {
    if (!drawing) return;
    const timer = setTimeout(() => {
      setDrawing((now) => (now?.id === drawing.id ? undefined : now));
      // Only if the asset is still shown and judged (Undo while drawing stops the pass).
      const judgedHere =
        isJudged(marksRef.current.get(drawing.assetId)) &&
        !endedRef.current &&
        listRef.current[indexRef.current]?.assetId === drawing.assetId;
      if (judgedHere) advanceRef.current();
    }, PASS_TIMING.markDrawMs);
    return () => clearTimeout(timer);
  }, [drawing]);

  const [chosen, setChosen] = useState<number>();
  /** Is the pass at the end (after the last verdict, with `→` after the last asset or "End pass")? */
  const [ended, setEnded] = useState(false);
  const endedRef = useRef(ended);
  endedRef.current = ended;
  const index = chosen ?? (entries ? startIndex(entries, search.at) : 0);
  const indexRef = useRef(index);
  indexRef.current = index;
  /** What the screen reader hears after a change ("3 of 8: Boom"). */
  const [announcement, setAnnouncement] = useState("");
  /** After a change focus goes to the new asset's name (or the end's heading). */
  const [focusNext, setFocusNext] = useState(false);
  // The positions the pass wrote to the URL itself: they come back delayed and are not a jump.
  const own = useRef<string[]>([]);
  useEffect(() => {
    if (!entries || search.at === undefined) return;
    const k = own.current.indexOf(search.at);
    if (k >= 0) {
      own.current = own.current.slice(k + 1);
      return;
    }
    const i = entries.findIndex((entry) => entry.slug === search.at);
    if (i >= 0) {
      setChosen(i);
      setEnded(false);
    }
  }, [search.at, entries]);

  // Audio only autoplays after a gesture on this page; without one the browser would refuse.
  const gestured = useRef(false);
  useEffect(() => {
    const on = () => {
      gestured.current = true;
    };
    document.addEventListener("keydown", on, true);
    document.addEventListener("pointerdown", on, true);
    return () => {
      document.removeEventListener("keydown", on, true);
      document.removeEventListener("pointerdown", on, true);
    };
  }, []);

  const verdicts = useVerdicts(
    (entry) =>
      router.buildLocation({
        to: "/p/$project/pass",
        params: { project: project.slug },
        search: { type: search.type, at: entry.slug },
      }).href,
  );
  const exit = () =>
    void router.navigate({
      to: "/p/$project",
      params: { project: project.slug },
      search: { type: search.type },
    });
  const list = entries ?? [];
  const listRef = useRef(list);
  listRef.current = list;
  const allJudged = (state: PassMarks) =>
    list.length > 0 && list.every((entry) => isJudged(state.get(entry.assetId)));
  const goTo = (i: number, focus = true) => {
    const entry = list[i];
    if (!entry) return;
    setDrawing(undefined);
    setChosen(i);
    setEnded(false);
    own.current.push(entry.slug);
    onAt(entry.slug);
    setAnnouncement(t("pass.announce", { index: i + 1, total: list.length, name: entry.name }));
    setFocusNext(focus);
  };
  const goToRef = useRef(goTo);
  goToRef.current = goTo;
  /** To the end; the position (`?at=`) stays, `←` leads back from there to the last asset. */
  const end = () => {
    setDrawing(undefined);
    setEnded(true);
    setAnnouncement(t("pass.end.title", { count: passSummary(list, marksRef.current).judged }));
    setFocusNext(true);
  };
  /** Paging through the assets and the end after them, wrapping around. */
  const step = (direction: 1 | -1) => {
    const at = ended ? list.length : index;
    const next = (at + direction + list.length + 1) % (list.length + 1);
    if (next === list.length) end();
    else goTo(next);
  };
  const advance = () => {
    const after = nextOpen(list, marksRef.current, indexRef.current);
    if (after !== undefined) goTo(after);
    else end();
  };
  advanceRef.current = advance;

  // While the "Others" sheet is open it owns `Esc` (it closes itself). At the end the arrows page here (an asset's keys
  // are attached in `PassAsset`).
  const [sheetOpen, setSheetOpen] = useState(false);
  useShortcuts(
    sheetOpen
      ? []
      : [
          { key: "Escape", description: "pass.keys.back", handler: exit },
          ...(ended
            ? [
                { key: "ArrowLeft", description: "pass.keys.previous", handler: () => step(-1) },
                { key: "ArrowRight", description: "pass.keys.next", handler: () => step(1) },
              ]
            : []),
        ],
  );

  // Sync with the hold store. If a verdict fails while the end is shown, the pass returns to the failed asset; if "Undo"
  // takes one back after all were judged, to the reopened one.
  // biome-ignore lint/correctness/useExhaustiveDependencies: only the store triggers the sync; `list` is fixed with the snapshot
  useEffect(() => {
    const before = marksRef.current;
    const next = reconcileMarks(before, held);
    if (next === before) return;
    marksRef.current = next;
    setMarks(next);
    if (!endedRef.current) return;
    const failed = list.findIndex(
      (entry) =>
        next.get(entry.assetId)?.state === "failed" &&
        before.get(entry.assetId)?.state !== "failed",
    );
    const reopened =
      failed >= 0
        ? failed
        : allJudged(before) && !allJudged(next)
          ? nextOpen(list, next, list.length - 1)
          : undefined;
    if (reopened !== undefined) goToRef.current(reopened);
  }, [held]);

  if (snapshot.isPending) return <LoadingState rows={4} />;
  if (hardError(snapshot)) {
    return <ErrorState error={snapshot.error} onRetry={() => snapshot.refetch()} />;
  }
  const back = (
    <Button asChild variant="ghost" size="sm" className="min-w-0 justify-self-start">
      <Link to="/p/$project" params={{ project: project.slug }} search={{ type: search.type }}>
        <ArrowLeftIcon />
        <Crate color={project.color} size="xs" />
        <span className="truncate">{project.name}</span>
      </Link>
    </Button>
  );
  if (list.length === 0) {
    return (
      <div data-crate={project.color} className="mx-auto grid w-full max-w-3xl gap-4">
        {back}
        <EmptyState title={t("pass.empty")} hint={t("pass.emptyHint")} />
      </div>
    );
  }

  const judge = (entry: CastEntry, mark: PassMark) => {
    // From the latest state, not this render's (the comment only reports after the server's response).
    const next = new Map(marksRef.current).set(entry.assetId, mark);
    putMarks(next);
    const kind = verdictMarkKind(mark);
    if (kind && PASS_TIMING.markDrawMs > 0) {
      setDrawing({ id: ++draws.current, assetId: entry.assetId, kind });
    } else advance();
  };
  const current = list[Math.min(index, list.length - 1)] as CastEntry;
  // The snapshot entries (all types) without a verdict in this pass: that many are marked by "Mark rest as seen".
  const rest = (open ?? []).filter((entry) => !isJudged(marks.get(entry.assetId))).length;

  /**
   * After a click on a pass button (waveform, variant, progress) Enter and Space belong to the page's keys again, not to
   * the last clicked button: focus moves to the asset's name. Triggered by keyboard (`detail` 0) it stays where it is;
   * clicks in dialogs (portals, not in this element's DOM) do not count.
   */
  const refocus = (event: MouseEvent<HTMLDivElement>) => {
    const target = event.target as Element;
    if (event.detail === 0 || !event.currentTarget.contains(target) || !target.closest("button")) {
      return;
    }
    document.getElementById(ended ? "pass-end" : "pass-asset-name")?.focus({ preventScroll: true });
  };

  return (
    // On desktop a column at window height (`min-h-full` of the scrolling `main`): header, asset and progress; the
    // asset's stage takes what remains.
    // Room at the top for the verdict notices (fixed at the top edge) while one is shown: they cover neither name nor
    // summary, not even several (`useNoticeRoom`). The project colour (`data-crate`) applies to the whole page.
    // biome-ignore lint/a11y/noStaticElementInteractions: only intercepts clicks on the buttons inside (focus), no interaction of its own
    // biome-ignore lint/a11y/useKeyWithClickEvents: with the keyboard focus stays where it is
    <div
      ref={setPage}
      data-slot="pass-page"
      data-crate={project.color}
      className="grid min-h-full w-full min-w-0 grid-cols-[minmax(0,1fr)] gap-3 max-lg:grid-rows-[auto_auto_1fr] lg:flex lg:flex-col"
      style={noticeRoom > 0 ? { paddingTop: noticeRoom } : undefined}
      onClick={refocus}
    >
      <p aria-live="polite" className="sr-only">
        {announcement}
      </p>
      {/* The narrow header: project, "n of m", key help (from `lg`, like all key hints) and End. */}
      <div className="flex min-w-0 items-center gap-2 max-lg:-order-2">
        {back}
        <p className="flex shrink-0 items-baseline gap-2">
          <span className="font-bold font-heading text-base [font-stretch:90%] max-lg:hidden">
            {t("pass.title")}
          </span>
          {!ended && (
            <span className="font-mono text-muted-foreground text-xs tabular-nums">
              {t("pass.progress", { index: index + 1, total: list.length })}
            </span>
          )}
        </p>
        <div className="ml-auto flex shrink-0 items-center gap-1">
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={t("shortcuts.hint")}
            aria-keyshortcuts={HELP_KEY}
            title={`${t("shortcuts.hint")} (${HELP_KEY})`}
            className="max-lg:hidden"
            onClick={openHelp}
          >
            <CircleHelpIcon />
          </Button>
          {!ended && (
            <Button type="button" variant="ghost" size="sm" onClick={end}>
              {t("pass.finish")}
            </Button>
          )}
        </div>
      </div>
      {ended ? (
        <PassEnd
          project={project}
          entries={list}
          rest={rest}
          marks={marks}
          asOf={snapshot.data.asOf}
          type={search.type}
          focus={focusNext}
        />
      ) : (
        <PassAsset
          key={current.assetId}
          project={project.slug}
          synced={snapshot.data.syncedAt != null}
          entry={current}
          focus={focusNext}
          autoplay={gestured.current}
          mark={marks.get(current.assetId)}
          drawing={
            drawing?.assetId === current.assetId && isJudged(marks.get(current.assetId))
              ? drawing.kind
              : undefined
          }
          verdicts={verdicts}
          mayWrite={mayWrite}
          mayComment={mayComment}
          onJudged={(mark) => judge(current, mark)}
          onStep={step}
          onSheetChange={setSheetOpen}
        />
      )}
      {/* On desktop below the buttons; on phones below the header, because the buttons stick to the bottom edge. */}
      <div className="min-w-0 max-lg:-order-1">
        <ProgressStrip entries={list} marks={marks} index={ended ? -1 : index} onJump={goTo} />
      </div>
    </div>
  );
}
