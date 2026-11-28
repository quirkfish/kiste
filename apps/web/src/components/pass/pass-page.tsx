import type { Project } from "@kiste/api";
import { useQuery } from "@tanstack/react-query";
import { Link, useRouter } from "@tanstack/react-router";
import { cn } from "cn";
import { ArrowLeftIcon } from "lucide-react";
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
import { passSnapshotQuery } from "@/api";
import { MarkSeen } from "@/components/cast/cast-list";
import { judgedAssetIds, useVerdicts } from "@/components/cast/verdicts";
import { markLabel, PassAsset } from "@/components/pass/pass-asset";
import { heldActions, useHeldActions } from "@/components/sets/held";
import { useShortcuts } from "@/components/shortcuts";
import { EmptyState, ErrorState, LoadingState } from "@/components/states";
import { Button } from "@/components/ui/button";
import { useCan } from "@/lib/can";
import type { CastEntry } from "@/lib/cast";
import { hardError } from "@/lib/errors";
import { seenProjectSlugs } from "@/lib/held-actions";
import { useWide } from "@/lib/hooks";
import {
  isJudged,
  nextOpen,
  type PassMark,
  type PassMarks,
  type PassSearch,
  passOrder,
  passSummary,
  reconcileMarks,
  startIndex,
} from "@/lib/pass";

/** Die Farbe eines Urteils im Fortschritt; ohne Urteil (oder gescheitert) die ruhige Linie. */
const MARK_TONES: Record<PassMark["verdict"], string> = {
  confirmed: "bg-status-approved",
  repicked: "bg-signal",
  none: "bg-status-rejected",
  commented: "bg-status-review",
};

/**
 * Bis zu so vielen Assets hat jedes einen eigenen Balken mit Sprung; darüber würden die Balken schmaler als etwa 6 px, und
 * hunderte Tabstopps lägen vor dem Inhalt (der erste Durchgang durch kritzel hat gut 250 Assets).
 */
export const PROGRESS_BUTTONS = 40;

/**
 * Der Fortschritt: bis `PROGRESS_BUTTONS` ein Balken je Asset in der Farbe seines Urteils, der aktuelle umrandet, ein Klick
 * springt hin; darüber ein einziger Balken, in dem jedes Asset ein gleich breites Stück in der Farbe seines Urteils hat
 * (das aktuelle dunkel), ohne Sprung. „3 von 8“ steht in beiden Fällen über dem Namen. Am Handy (unter `lg`) immer der
 * eine Balken: Balken von 8 px wären keine Ziele für einen Finger (44 px, ADR 0015).
 */
function PassProgress({
  entries,
  marks,
  index,
  onJump,
}: {
  entries: readonly CastEntry[];
  marks: PassMarks;
  index: number;
  onJump: (index: number) => void;
}) {
  const { t } = useTranslation();
  const wide = useWide();
  const judgedOf = (entry: CastEntry) => {
    const mark = marks.get(entry.assetId);
    return mark && isJudged(mark) ? mark : undefined;
  };
  if (entries.length > PROGRESS_BUTTONS || !wide) {
    const judged = entries.filter((entry) => judgedOf(entry)).length;
    return (
      <div
        role="img"
        data-slot="pass-progress-bar"
        aria-label={t("pass.progressBar", { judged, total: entries.length })}
        className="flex h-2 min-w-0 overflow-hidden rounded-full bg-border"
      >
        {entries.map((entry, i) => {
          const mark = judgedOf(entry);
          return (
            <span
              key={entry.assetId}
              className={cn(
                "h-full min-w-0 flex-1",
                mark && MARK_TONES[mark.verdict],
                i === index && "bg-foreground",
              )}
            />
          );
        })}
      </div>
    );
  }
  return (
    <nav aria-label={t("pass.progressLabel")} className="flex gap-1">
      {entries.map((entry, i) => {
        const mark = marks.get(entry.assetId);
        const judged = mark && isJudged(mark) ? mark : undefined;
        return (
          <button
            key={entry.assetId}
            type="button"
            data-mark={judged?.verdict ?? "open"}
            aria-current={i === index ? "step" : undefined}
            aria-label={t("pass.jump", {
              name: entry.name,
              state: judged ? markLabel(t, judged) : t("pass.open"),
            })}
            onClick={() => onJump(i)}
            className={cn(
              "h-2 min-w-0 flex-1 rounded-full bg-border outline-none focus-visible:ring-3 focus-visible:ring-ring/50",
              judged && MARK_TONES[judged.verdict],
              i === index && "ring-2 ring-foreground ring-offset-2 ring-offset-background",
            )}
          />
        );
      })}
    </nav>
  );
}

/**
 * Das Ende des Durchgangs: was entschieden wurde (bestätigt, umgewählt, keiner passt, kommentiert), was davon an den
 * Agenten geht, „Rest als gesehen markieren“ (dieselbe zurückgehaltene Marke wie „Alles gesehen“ der Projektseite, bis
 * `asOf` des Abzugs) und „Zur Projektseite“.
 */
function PassEnd({
  project,
  entries,
  marks,
  asOf,
  type,
  focus,
}: {
  project: Project;
  entries: readonly CastEntry[];
  marks: PassMarks;
  asOf: string;
  type: PassSearch["type"];
  /** Nach dem letzten Urteil geht der Fokus auf die Überschrift. */
  focus: boolean;
}) {
  const { t } = useTranslation();
  const router = useRouter();
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (focus) heading.current?.focus({ preventScroll: true });
  }, [focus]);
  const { counts, toAgent } = passSummary(entries, marks);
  const pickOf = (entry: CastEntry) => entry.currentRun?.pick ?? null;
  return (
    <section aria-labelledby="pass-end" className="grid gap-3">
      <h1 ref={heading} id="pass-end" tabIndex={-1} className="font-semibold text-2xl outline-none">
        {t("pass.end.title", { count: entries.length })}
      </h1>
      <p>{t("pass.end.counts", counts)}</p>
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
          label="pass.end.markSeen"
          pin={() => router.state.location.href}
        />
      </div>
    </section>
  );
}

/** Abstand zwischen dem letzten Hinweis und dem, was darunter steht. */
const NOTICE_GAP = 8;

/**
 * Wie viel Platz die Seite `page` oben freihalten muss, damit die Hinweise der Urteile (fest am oberen Rand, `HeldNotices`)
 * weder den Namen noch die Zusammenfassung verdecken: von ihrem Anfang (wie ohne Scrollen) bis unter den letzten Hinweis.
 * Es können mehrere sein (jeder gescheiterte mit seiner Fehlerzeile und dazu der jüngste), und am Handy brechen sie um; darum
 * gemessen statt geschätzt: nach jeder Änderung der Aktionen (`held`), der Größe der Hinweise und des Fensters.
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
  // biome-ignore lint/correctness/useExhaustiveDependencies: `held` ändert die Hinweise; gemessen wird ihr DOM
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
 * Der Durchgang (ADR 0025, Abschnitt 4, #352). Er arbeitet auf einem Abzug der neuen Einträge, der beim Öffnen entsteht
 * (`passSnapshotQuery`, ohne die Assets, über die gerade ein Urteil wartet): Reihenfolge und „3 von 8“ bleiben stehen,
 * auch wenn beurteilte Einträge die Liste des Servers verlassen. Die Stelle steht in `?at=` (`onAt` ersetzt die Adresse);
 * kommt eine andere von außen (Rückgängig führt zur Stelle des Urteils zurück), springt der Durchgang dorthin.
 *
 * Nach einem Urteil folgt das nächste Asset ohne Urteil, ohne auf die 5 s des Rückhalts zu warten; dessen Ton spielt
 * sofort, sobald es auf dieser Seite eine Geste gab (Taste oder Klick). Haben alle eins, kommt die Zusammenfassung. `Esc`
 * führt zur Projektseite.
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
  const held = useHeldActions();
  const [page, setPage] = useState<HTMLDivElement | null>(null);
  const noticeRoom = useNoticeRoom(page, held);
  const mayWrite = useCan(project.slug, "write");
  const mayComment = useCan(project.slug, "comment");
  // Jedes Öffnen nimmt einen eigenen Abzug; was beim Öffnen schon beurteilt wird (oder gesehen), gehört nicht hinein.
  const [opened] = useState(() => {
    const actions = heldActions.getSnapshot();
    return {
      at: Date.now(),
      judged: judgedAssetIds(actions),
      seen: seenProjectSlugs(actions).has(project.slug),
    };
  });
  const snapshot = useQuery(passSnapshotQuery(project.slug, search.type, opened.at));
  const entries = useMemo(
    () =>
      snapshot.data &&
      (opened.seen
        ? []
        : passOrder(
            snapshot.data.items.filter((entry) => !opened.judged.has(entry.assetId)),
            (type) => t(`assets.type.${type}`),
          )),
    [snapshot.data, opened, t],
  );

  const [marks, setMarks] = useState<PassMarks>(() => new Map());
  // Der jüngste Stand für Rückrufe, die später kommen (ein Kommentar nach der Antwort des Servers): Sie sollen nichts
  // überschreiben, was der Abgleich inzwischen geändert hat.
  const marksRef = useRef(marks);
  const putMarks = (next: PassMarks) => {
    marksRef.current = next;
    setMarks(next);
  };

  const [chosen, setChosen] = useState<number>();
  const index = chosen ?? (entries ? startIndex(entries, search.at) : 0);
  const indexRef = useRef(index);
  indexRef.current = index;
  /** Was der Screenreader nach einem Wechsel hört („3 von 8: Boom“). */
  const [announcement, setAnnouncement] = useState("");
  /** Nach einem Wechsel geht der Fokus auf den Namen des neuen Assets (bzw. die Überschrift des Endes). */
  const [focusNext, setFocusNext] = useState(false);
  // Die Stellen, die der Durchgang selbst in die Adresse geschrieben hat: Sie kommen verzögert zurück und sind kein Sprung.
  const own = useRef<string[]>([]);
  useEffect(() => {
    if (!entries || search.at === undefined) return;
    const k = own.current.indexOf(search.at);
    if (k >= 0) {
      own.current = own.current.slice(k + 1);
      return;
    }
    const i = entries.findIndex((entry) => entry.slug === search.at);
    if (i >= 0) setChosen(i);
  }, [search.at, entries]);

  // Ein Ton spielt von selbst erst nach einer Geste auf dieser Seite; ohne sie verweigerte der Browser es.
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
        to: "/p/$project/durchgang",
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
  // Solange das Blatt „Andere“ offen ist, gehört `Esc` ihm (es schließt sich).
  const [sheetOpen, setSheetOpen] = useState(false);
  useShortcuts(sheetOpen ? [] : [{ key: "Escape", description: "pass.keys.back", handler: exit }]);

  const list = entries ?? [];
  const allJudged = (state: PassMarks) =>
    list.length > 0 && list.every((entry) => isJudged(state.get(entry.assetId)));
  const goTo = (i: number, focus = true) => {
    const entry = list[i];
    if (!entry) return;
    setChosen(i);
    own.current.push(entry.slug);
    onAt(entry.slug);
    setAnnouncement(t("pass.announce", { index: i + 1, total: list.length, name: entry.name }));
    setFocusNext(focus);
  };
  const goToRef = useRef(goTo);
  goToRef.current = goTo;

  // Abgleich mit dem Rückhalt-Speicher. Scheitert ein Urteil, während schon die Zusammenfassung steht, geht der Durchgang
  // zum gescheiterten Asset zurück (und nicht zum zuletzt beurteilten).
  // biome-ignore lint/correctness/useExhaustiveDependencies: nur der Speicher löst den Abgleich aus; `list` steht mit dem Abzug fest
  useEffect(() => {
    const before = marksRef.current;
    const next = reconcileMarks(before, held);
    if (next === before) return;
    marksRef.current = next;
    setMarks(next);
    if (allJudged(before) && !allJudged(next)) {
      const failed = list.findIndex(
        (entry) =>
          next.get(entry.assetId)?.state === "failed" &&
          before.get(entry.assetId)?.state !== "failed",
      );
      const open = failed >= 0 ? failed : nextOpen(list, next, list.length - 1);
      if (open !== undefined) goToRef.current(open);
    }
  }, [held]);

  if (snapshot.isPending) return <LoadingState rows={4} />;
  if (hardError(snapshot)) {
    return <ErrorState error={snapshot.error} onRetry={() => snapshot.refetch()} />;
  }
  const back = (
    <Button asChild variant="ghost" size="sm" className="justify-self-start">
      <Link to="/p/$project" params={{ project: project.slug }} search={{ type: search.type }}>
        <ArrowLeftIcon />
        {project.name}
      </Link>
    </Button>
  );
  if (list.length === 0) {
    return (
      <div className="mx-auto grid w-full max-w-3xl gap-4">
        {back}
        <EmptyState title={t("pass.empty")} hint={t("pass.emptyHint")} />
      </div>
    );
  }

  const judge = (entry: CastEntry, mark: PassMark) => {
    // Aus dem jüngsten Stand, nicht aus dem dieses Renderns (der Kommentar meldet sich erst nach der Antwort des Servers).
    const next = new Map(marksRef.current).set(entry.assetId, mark);
    putMarks(next);
    const after = nextOpen(list, next, indexRef.current);
    if (after !== undefined) goTo(after);
    else {
      setAnnouncement(t("pass.end.title", { count: list.length }));
      setFocusNext(true);
    }
  };
  const done = allJudged(marks);
  const current = list[Math.min(index, list.length - 1)] as CastEntry;

  /**
   * Nach einem Klick auf eine Schaltfläche des Durchgangs (Wellenform, Variante, Fortschritt) gehören Enter und Leertaste
   * wieder den Tasten der Seite, nicht der zuletzt geklickten Schaltfläche: Der Fokus geht auf den Namen des Assets. Mit
   * der Tastatur ausgelöst (`detail` 0) bleibt er, wo er ist; Klicks in Dialogen (Portale, nicht im DOM dieses Elements)
   * zählen nicht.
   */
  const refocus = (event: MouseEvent<HTMLDivElement>) => {
    const target = event.target as Element;
    if (event.detail === 0 || !event.currentTarget.contains(target) || !target.closest("button")) {
      return;
    }
    document.getElementById(done ? "pass-end" : "pass-asset-name")?.focus({ preventScroll: true });
  };

  return (
    // Oben Platz für die Hinweise der Urteile (fest am oberen Rand), solange einer dasteht: Sie verdecken weder Namen noch
    // Zusammenfassung, auch nicht mehrere (`useNoticeRoom`).
    // biome-ignore lint/a11y/noStaticElementInteractions: fängt nur die Klicks der Schaltflächen darin ab (Fokus), keine eigene Bedienung
    // biome-ignore lint/a11y/useKeyWithClickEvents: mit der Tastatur bleibt der Fokus, wo er ist
    <div
      ref={setPage}
      data-slot="pass-page"
      className="mx-auto grid w-full max-w-3xl gap-4 max-lg:min-h-full max-lg:grid-rows-[auto_auto_1fr]"
      style={noticeRoom > 0 ? { paddingTop: noticeRoom } : undefined}
      onClick={refocus}
    >
      <p aria-live="polite" className="sr-only">
        {announcement}
      </p>
      {back}
      <PassProgress entries={list} marks={marks} index={index} onJump={goTo} />
      {done ? (
        <PassEnd
          project={project}
          entries={list}
          marks={marks}
          asOf={snapshot.data.asOf}
          type={search.type}
          focus={focusNext}
        />
      ) : (
        <PassAsset
          key={current.assetId}
          project={project.slug}
          entry={current}
          focus={focusNext}
          heading={
            <p className="font-mono text-muted-foreground text-xs">
              {t("pass.progress", { index: index + 1, total: list.length })}
            </p>
          }
          autoplay={gestured.current}
          mark={marks.get(current.assetId)}
          verdicts={verdicts}
          mayWrite={mayWrite}
          mayComment={mayComment}
          onJudged={(mark) => judge(current, mark)}
          onStep={(direction) => goTo((index + direction + list.length) % list.length)}
          onSheetChange={setSheetOpen}
        />
      )}
    </div>
  );
}
