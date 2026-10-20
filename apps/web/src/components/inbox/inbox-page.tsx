import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { cn } from "cn";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { inboxCountsQuery, inboxQuery } from "@/api";
import { AssetEntry } from "@/components/inbox/asset-entry";
import type { CompareMode } from "@/components/inbox/inbox-compare";
import { InboxList } from "@/components/inbox/inbox-list";
import { SetEntry } from "@/components/inbox/set-entry";
import { useShortcuts } from "@/components/shortcuts";
import { hardError } from "@/lib/errors";
import {
  type InboxSearch,
  loadSeen,
  markSeen,
  moveSelection,
  saveSeen,
  selectEntry,
  sideOf,
} from "@/lib/inbox";

/** Hat niemand etwas im Fokus (das Element, das ihn hatte, ist weg), liegt er auf `body`. */
const focusLost = () => !document.activeElement || document.activeElement === document.body;

/**
 * Der Text für eine `aria-live`-Region, die Änderungen ansagt: Der erste Stand (beim Laden) bleibt stumm, jeder
 * andere danach wird gesagt. `undefined` heißt, es gibt noch nichts zu sagen.
 */
function useAnnouncement(message: string | undefined) {
  const [announced, setAnnounced] = useState("");
  const previous = useRef<string>(undefined);
  useEffect(() => {
    if (message === undefined) return;
    if (previous.current !== undefined && previous.current !== message) setAnnounced(message);
    previous.current = message;
  }, [message]);
  return announced;
}

/**
 * Der Eingang (F-115, ADR 0012): links die Liste („Wartet auf dich“ und „Wartet auf Agenten“, Filter, Gruppen nach Tag),
 * rechts das Detail des gewählten Eintrags, in dem man entscheidet. Am Handy ist je eines von beiden die ganze Seite.
 *
 * Gewählt ist, was die Adresse nennt (`entry`); sonst der erste. Verschwindet der gewählte Eintrag, weil er entschieden ist
 * (Freigeben, Verwerfen, ein Kommentar legt den Ball zum Agenten), rückt der nächste an seine Stelle, beim letzten der
 * vorige. `J` und `K` wechseln den Eintrag. Nach einem Wechsel, den die Daten auslösten, geht der Fokus zur Überschrift des
 * Details, wenn er sonst verloren wäre. Ansagen: der Wechsel, die Entscheidung und die Zähler, je in einer eigenen
 * `aria-live`-Region.
 */
export function InboxPage({
  search,
  onSearchChange,
}: {
  search: InboxSearch;
  onSearchChange: (search: InboxSearch, options?: { replace?: boolean }) => void;
}) {
  const { t } = useTranslation();
  const side = sideOf(search);
  const list = useInfiniteQuery(inboxQuery(side, search.project));
  const counts = useQuery(inboxCountsQuery);
  const { hasNextPage, isFetching, isFetchingNextPage, fetchNextPage } = list;

  // Die API filtert nicht nach Typ; die Ansicht filtert die geladenen Einträge.
  const entries = useMemo(() => {
    const loaded = list.data?.pages.flatMap((page) => page.items) ?? [];
    return search.type ? loaded.filter((entry) => entry.type === search.type) : loaded;
  }, [list.data, search.type]);
  const refs = entries.map((entry) => entry.ref);

  // Was gerade gewählt war, merkt sich die Ansicht, damit ein neuer Eintrag oben nicht wegnimmt, was man liest, und
  // damit nach einer Entscheidung der nächste folgt. Es gilt nur in derselben Liste mit denselben Filtern.
  const context = `${side}|${search.project ?? ""}|${search.type ?? ""}`;
  const last = useRef<{ context: string; ref: string; index: number }>(undefined);
  const selectedRef = selectEntry(
    refs,
    search.entry,
    last.current?.context === context ? last.current : undefined,
  );
  const selected = entries.find((entry) => entry.ref === selectedRef);
  const index = selectedRef ? refs.indexOf(selectedRef) : -1;
  // Welche Einträge die Ansicht schon gezeigt hat: Fehlt einer von ihnen später, ist er entschieden und weg.
  const shownRefs = useRef(new Set<string>());
  useEffect(() => {
    if (!selectedRef) return;
    shownRefs.current.add(selectedRef);
    last.current = { context, ref: selectedRef, index };
  });

  // Nennt die Adresse einen Eintrag, den es nicht (mehr) gibt: Hat die Ansicht ihn schon gezeigt, ist er entschieden und
  // weg. Sonst kann er auf einer späteren Seite stehen, und die Ansicht lädt weiter. Danach gleicht sie die Adresse mit
  // dem ab, was gewählt ist.
  const missing = search.entry !== undefined && !refs.includes(search.entry);
  const gone = search.entry !== undefined && missing && shownRefs.current.has(search.entry);
  useEffect(() => {
    if (!missing || isFetching) return;
    if (hasNextPage && !gone) void fetchNextPage();
    else onSearchChange({ ...search, entry: selectedRef }, { replace: true });
  }, [missing, gone, isFetching, hasNextPage, fetchNextPage, onSearchChange, search, selectedRef]);

  // Gesehen: Der Eintrag war im Detail zu sehen. Am Handy gilt das nur, wenn man ihn geöffnet hat.
  const [seen, setSeen] = useState(loadSeen);
  useEffect(() => saveSeen(seen), [seen]);
  useEffect(() => {
    const split = window.matchMedia?.("(min-width: 64rem)").matches ?? true;
    if (selected && (split || search.entry !== undefined)) {
      setSeen((current) => markSeen(current, side, selected));
    }
  }, [selected, side, search.entry]);

  // Welchen Eintrag die Person gewählt hat (J, K, Klick); so unterscheidet die Ansicht ihren Wechsel von dem der Daten.
  const personChose = useRef<string>(undefined);
  function go(step: 1 | -1) {
    if (!selectedRef) return;
    const next = moveSelection(refs, selectedRef, step);
    if (next !== undefined && next !== selectedRef) {
      personChose.current = next;
      onSearchChange({ ...search, entry: next }, { replace: true });
    } else if (step === 1 && hasNextPage) {
      void fetchNextPage();
    }
  }
  useShortcuts(
    entries.length > 0
      ? [
          { key: "j", description: "inbox.shortcuts.next", handler: () => go(1) },
          { key: "k", description: "inbox.shortcuts.previous", handler: () => go(-1) },
        ]
      : [],
  );

  // Wechselt die Auswahl, sagt die Ansicht den neuen Eintrag an. Hat nicht die Person gewechselt, sondern die Daten (der
  // Eintrag ist entschieden und weg), und ist der Fokus dabei verloren gegangen, nimmt ihn die Überschrift des Details
  // (oder der leeren Liste): Tastatur und Screenreader beginnen dort, nicht am Seitenanfang.
  const page = useRef<HTMLDivElement>(null);
  const previous = useRef<string>(undefined);
  const [entryAnnouncement, setEntryAnnouncement] = useState("");
  useEffect(() => {
    const before = previous.current;
    previous.current = selectedRef;
    if (before === undefined || before === selectedRef) return;
    const byPerson = selectedRef !== undefined && personChose.current === selectedRef;
    personChose.current = undefined;
    setEntryAnnouncement(
      selected
        ? t("inbox.announce.entry", {
            name: selected.name,
            number: index + 1,
            total: entries.length,
          })
        : t(`inbox.empty.${side}.title`),
    );
    if (!byPerson && focusLost()) {
      page.current
        ?.querySelector<HTMLElement>("[data-inbox-focus]")
        ?.focus({ preventScroll: true });
    }
  }, [selectedRef, selected, index, entries.length, side, t]);

  const [decision, setDecision] = useState("");
  const countsAnnouncement = useAnnouncement(
    counts.data ? t("inbox.announce.counts", counts.data) : undefined,
  );
  const [chosenMode, setChosenMode] = useState<CompareMode>();
  // Bei „Wartet auf Agenten“ geht es um die eine Version, bei der man etwas gesagt hat; Vorher und Nachher kann man wählen.
  const mode = chosenMode ?? (side === "agents" ? "only" : "side");

  const chosen = search.entry !== undefined && selected !== undefined;
  const detail = selected && {
    entry: selected,
    side,
    position: { number: index + 1, total: entries.length },
    onMove: go,
    onBack: () => onSearchChange({ ...search, entry: undefined }),
  };

  return (
    <div ref={page} className="flex min-h-0 flex-1">
      <InboxList
        side={side}
        search={search}
        onSearchChange={onSearchChange}
        counts={counts.data}
        entries={entries}
        selected={selectedRef}
        seen={seen}
        status={list.isPending ? "loading" : hardError(list) ? "error" : "ready"}
        error={list.error}
        hasMore={hasNextPage}
        loadingMore={isFetchingNextPage}
        onLoadMore={() => void fetchNextPage()}
        onRetry={() => void list.refetch()}
        onSelect={(ref) => {
          personChose.current = ref;
        }}
        // Am Handy sind Liste und Detail je die ganze Seite: Ist ein Eintrag geöffnet, steht nur er da.
        className={cn("w-full lg:w-[340px] lg:shrink-0 lg:border-r", chosen && "max-lg:hidden")}
      />
      <div className={cn("flex min-h-0 min-w-0 flex-1 flex-col", !chosen && "max-lg:hidden")}>
        {detail &&
          (detail.entry.kind === "candidate_set" ? (
            <SetEntry key={detail.entry.assetId} {...detail} />
          ) : (
            <AssetEntry
              key={detail.entry.assetId}
              {...detail}
              mode={mode}
              onModeChange={setChosenMode}
              onDecided={setDecision}
            />
          ))}
      </div>
      {/* Kein `role="status"`: Das ist die Rolle der Ladeanzeigen, und die Seite soll fertig keine mehr haben. */}
      <div className="sr-only">
        <p aria-live="polite" aria-atomic="true">
          {entryAnnouncement}
        </p>
        <p aria-live="polite" aria-atomic="true">
          {decision}
        </p>
        <p aria-live="polite" aria-atomic="true">
          {countsAnnouncement}
        </p>
      </div>
    </div>
  );
}
