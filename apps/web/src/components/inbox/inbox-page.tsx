import { unwrap } from "@kiste/api";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRouteContext } from "@tanstack/react-router";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { client, inboxCountsQuery, inboxQuery } from "@/api";
import { useAssetUpdate } from "@/components/asset-detail/use-asset-update";
import { FormError } from "@/components/form";
import { AssetEntry } from "@/components/inbox/asset-entry";
import type { CompareMode } from "@/components/inbox/inbox-compare";
import { emptyKey, InboxList } from "@/components/inbox/inbox-list";
import { SetEntry } from "@/components/inbox/set-entry";
import { useHeldActions } from "@/components/sets/held";
import { useShortcuts } from "@/components/shortcuts";
import { Button } from "@/components/ui/button";
import { hardError } from "@/lib/errors";
import { decidingSetIds } from "@/lib/held-actions";
import type { InboxEntry } from "@/lib/inbox";
import {
  type InboxSearch,
  loadSeen,
  markSeen,
  moveSelection,
  neighbourRef,
  recoverFocus,
  saveSeen,
  selectEntry,
  sideOf,
} from "@/lib/inbox";
import { useNoProjects } from "@/lib/projects";
import { cn } from "@/lib/utils";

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
 * Gewählt ist, was die Adresse nennt (`entry`); sonst der erste. Nach einer Entscheidung geht es zum nächsten Eintrag;
 * verschwindet der gewählte (entschieden, kommentiert, von außen geändert), rückt der nächste an seine Stelle, beim letzten
 * der vorige. Sets, über die gerade eine Entscheidung zurückgehalten wird (ADR 0020), blendet die Liste aus: Der Server
 * kennt sie noch als wartend, und „Rückgängig“ holt sie zurück. `J` und `K` wechseln den Eintrag. Geht dabei der Fokus verloren, nimmt ihn die Überschrift des Details.
 * Ansagen: der Wechsel, die Entscheidung und die Zähler, je in einer eigenen `aria-live`-Region.
 */
export function InboxPage({
  search,
  onSearchChange,
}: {
  search: InboxSearch;
  onSearchChange: (search: InboxSearch, options?: { replace?: boolean }) => void;
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const { me } = useRouteContext({ from: "/_app" });
  const side = sideOf(search);
  const narrowed = Boolean(search.project || search.type);
  const noProjects = useNoProjects();
  const list = useInfiniteQuery(inboxQuery(side, search.project));
  const counts = useQuery(inboxCountsQuery);
  const { hasNextPage, isFetching, isFetchingNextPage, fetchNextPage } = list;
  // Die Liste dieses Reiters und dieser Filter ist da, und der letzte Abruf gelang. Nach einem Fehler gilt sie als nicht
  // bereit: Dann fragt die Ansicht von selbst nicht weiter (sonst fragte sie bei jedem Fehler wieder).
  const ready = list.isSuccess;

  // Die API filtert nicht nach Typ; die Ansicht filtert die geladenen Einträge. Bei „Wartet auf dich“ fehlen Sets mit
  // zurückgehaltener Entscheidung schon jetzt (`hidden` zählt sie für „n von m“); bei Agenten erscheinen sie erst danach.
  const held = useHeldActions();
  const { entries, hidden } = useMemo(() => {
    const deciding = side === "agents" ? new Set<string>() : decidingSetIds(held);
    const loaded = list.data?.pages.flatMap((page) => page.items) ?? [];
    const shown = loaded.filter((entry) => !deciding.has(entry.assetId));
    return {
      entries: search.type ? shown.filter((entry) => entry.type === search.type) : shown,
      hidden: loaded.length - shown.length,
    };
  }, [list.data, search.type, held, side]);
  const refs = entries.map((entry) => entry.ref);

  // Was gerade gewählt war, merkt sich die Ansicht, damit ein neuer Eintrag oben nicht wegnimmt, was man liest, und
  // damit nach einer Entscheidung der nächste folgt. Es gilt nur in derselben Liste mit denselben Filtern.
  const context = `${side}|${search.project ?? ""}|${search.type ?? ""}`;
  const last = useRef<{ context: string; ref: string; index: number }>(undefined);
  // Welche Einträge die Ansicht schon gezeigt hat: Fehlt einer von ihnen später, ist er entschieden und weg.
  const shownRefs = useRef(new Set<string>());
  // Nennt die Adresse einen Eintrag, den die geladenen Seiten nicht haben: Hat die Ansicht ihn schon gezeigt, ist er weg.
  // Sonst kann er auf einer späteren Seite stehen; dann wählt sie bis zum Fund keinen anderen. Das Gleiche gilt, wenn der
  // Typfilter auf den geladenen Seiten nichts findet: Sie sucht weiter, statt „keine Treffer“ zu sagen.
  const missing = search.entry !== undefined && !refs.includes(search.entry);
  const gone = search.entry !== undefined && missing && shownRefs.current.has(search.entry);
  const filterEmpty = Boolean(search.type) && entries.length === 0;
  const searching =
    ((missing && !gone) || filterEmpty) && hasNextPage && !list.isFetchNextPageError;
  const selectedRef = searching
    ? undefined
    : selectEntry(refs, search.entry, last.current?.context === context ? last.current : undefined);
  const selected = entries.find((entry) => entry.ref === selectedRef);
  const index = selectedRef ? refs.indexOf(selectedRef) : -1;
  useEffect(() => {
    if (selectedRef) {
      shownRefs.current.add(selectedRef);
      last.current = { context, ref: selectedRef, index };
    } else if (ready && refs.length === 0) {
      // Leer geworden: Füllt sich die Liste neu, beginnt die Auswahl vorn, nicht am alten Platz.
      last.current = undefined;
    }
  });

  // Die Ansicht sucht den Eintrag der Adresse auf der nächsten Seite oder, wo es keine gibt (oder er schon weg ist), gleicht
  // sie die Adresse mit dem ab, was gewählt ist. Nach einem Fehler tut sie nichts (`ready`): Die Adresse bleibt, wie sie ist.
  useEffect(() => {
    if (!missing || isFetching || !ready) return;
    if (hasNextPage && !gone) void fetchNextPage();
    else onSearchChange({ ...search, entry: selectedRef }, { replace: true });
  }, [
    missing,
    gone,
    isFetching,
    ready,
    hasNextPage,
    fetchNextPage,
    onSearchChange,
    search,
    selectedRef,
  ]);

  // Die API filtert nicht nach Typ: Zeigt der Filter nichts und gibt es weitere Seiten, lädt die Ansicht nach.
  useEffect(() => {
    if (search.type && entries.length === 0 && hasNextPage && ready && !isFetching) {
      void fetchNextPage();
    }
  }, [search.type, entries.length, hasNextPage, ready, isFetching, fetchNextPage]);

  // Gesehen: Der Eintrag war im Detail zu sehen. Am Handy gilt das nur, wenn man ihn geöffnet hat.
  const [seen, setSeen] = useState(() => loadSeen(me.id));
  useEffect(() => saveSeen(me.id, seen), [me.id, seen]);
  useEffect(() => {
    const split = window.matchMedia?.("(min-width: 64rem)").matches ?? true;
    if (selected && (split || search.entry !== undefined)) {
      setSeen((current) => markSeen(current, side, selected));
    }
  }, [selected, side, search.entry]);

  // Welchen Eintrag die Person mit `J`/`K` gewählt hat: Dort bleibt der Fokus, wo er war (auf `body`).
  const keyChose = useRef<string>(undefined);
  function go(step: 1 | -1) {
    if (!selectedRef) return;
    const next = moveSelection(refs, selectedRef, step);
    if (next !== undefined && next !== selectedRef) {
      keyChose.current = next;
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

  // Die Zahl in „n von m“: Ohne Filter zählt die API alle Einträge der Liste, auch die noch nicht geladenen.
  const total =
    narrowed || !counts.data
      ? entries.length
      : Math.max(counts.data[side] - hidden, entries.length);

  // Wechselt die Auswahl, sagt die Ansicht den neuen Eintrag an (erst, wenn die Liste da ist: vorher wäre „leer“ falsch).
  // Hat nicht die Tastatur gewechselt, und ist der Fokus dabei verloren gegangen (das Element, das ihn hatte, ist weg oder
  // am Handy verborgen), nimmt ihn die Überschrift des Details oder der leeren Liste: Tastatur und Screenreader beginnen
  // dort, nicht am Seitenanfang.
  const page = useRef<HTMLDivElement>(null);
  const previous = useRef<string>(undefined);
  const [entryAnnouncement, setEntryAnnouncement] = useState("");
  useEffect(() => {
    if (!ready || searching) return;
    const before = previous.current;
    previous.current = selectedRef;
    if (before === undefined || before === selectedRef) return;
    const byKey = selectedRef !== undefined && keyChose.current === selectedRef;
    keyChose.current = undefined;
    setEntryAnnouncement(
      selected
        ? t("inbox.announce.entry", { name: selected.name, number: index + 1, total })
        : t(`${emptyKey(side, narrowed, noProjects)}.title`),
    );
    if (!byKey) recoverFocus(page.current);
  }, [ready, searching, selectedRef, selected, index, total, side, narrowed, noProjects, t]);

  // Am Handy ersetzen sich Liste und Detail: Das Element, das den Fokus hatte (die Zeile, der Zurück-Knopf), ist dann
  // verborgen. Der Fokus geht zur Überschrift des Details, beim Zurück zur gewählten Zeile.
  const chosen = search.entry !== undefined && selected !== undefined;
  const wasChosen = useRef(chosen);
  useEffect(() => {
    if (wasChosen.current === chosen) return;
    wasChosen.current = chosen;
    recoverFocus(page.current, chosen ? undefined : '[aria-current="page"]');
  }, [chosen]);

  // Der Stand der Seite für Rückrufe, die erst nach dem Auffrischen der Listen kommen.
  const latest = useRef({ search, onSearchChange, selectedRef });
  latest.current = { search, onSearchChange, selectedRef };

  const [decision, setDecision] = useState<{ message: string }>();
  // Eine Entscheidung kann die Leiste ändern, ohne dass die Auswahl wechselt (der Eintrag bleibt, ein Knopf entfällt): Hat
  // danach nichts den Fokus, nimmt ihn die Überschrift.
  useEffect(() => {
    if (!decision) return;
    const frame = requestAnimationFrame(() => recoverFocus(page.current));
    return () => cancelAnimationFrame(frame);
  }, [decision]);

  /**
   * Eine Entscheidung (Freigeben, Verwerfen, ein Kommentar bei „Wartet auf dich“) ist durch: Die Ansicht sagt sie an und
   * geht zum nächsten Eintrag (`advance`), auch wenn der entschiedene in der Liste bleibt, weil ihn ein anderer Grund hält
   * (eine Erwähnung). Verschwindet er, rückt der nächste ohnehin nach. Der Stand kommt aus dem Cache: Die Liste ist neu
   * geladen, auch wenn die Seite sie noch nicht gezeigt hat.
   */
  function done(ref: string, message: string, advance: boolean) {
    setDecision({ message });
    const now = latest.current;
    if (!advance || now.selectedRef !== ref) return;
    const data = queryClient.getQueryData(
      inboxQuery(sideOf(now.search), now.search.project).queryKey,
    );
    const current = (data?.pages.flatMap((p) => p.items) ?? [])
      .filter((entry) => !now.search.type || entry.type === now.search.type)
      .map((entry) => entry.ref);
    const next = current.includes(ref) ? neighbourRef(current, ref) : undefined;
    if (next) now.onSearchChange({ ...now.search, entry: next }, { replace: true });
  }

  // Zuletzt aus dem Eingang archiviert (#333): Die Meldung bietet „Rückgängig“ an, bis das Nächste archiviert wird.
  const [archived, setArchived] = useState<InboxEntry>();
  const update = useAssetUpdate();
  const unarchive = useMutation({
    mutationFn: async (entry: InboxEntry) =>
      unwrap(
        await client.api.POST("/assets/{id}/unarchive", {
          params: { path: { id: entry.assetId } },
        }),
      ),
    onSuccess: (asset, entry) => {
      update(asset);
      setArchived(undefined);
      latest.current.onSearchChange(
        { ...latest.current.search, entry: entry.ref },
        { replace: true },
      );
    },
  });

  const countsAnnouncement = useAnnouncement(
    counts.data ? t("inbox.announce.counts", counts.data) : undefined,
  );
  const [chosenMode, setChosenMode] = useState<CompareMode>();
  // Bei „Wartet auf Agenten“ geht es um die eine Version, bei der man etwas gesagt hat; Vorher und Nachher kann man wählen.
  // Sonst gilt, was zum Gerät passt (`InboxCompare`: am Rechner nebeneinander, am Handy die neue Version).
  const mode = chosenMode ?? (side === "agents" ? "only" : undefined);

  const detail = selected && {
    entry: selected,
    side,
    position: { number: index + 1, total, more: hasNextPage },
    onMove: go,
    onBack: () => onSearchChange({ ...search, entry: undefined }),
    onArchived: (entry: InboxEntry) => {
      unarchive.reset();
      setArchived(entry);
    },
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
        status={
          list.isPending || (searching && entries.length === 0)
            ? "loading"
            : hardError(list)
              ? "error"
              : "ready"
        }
        error={list.error}
        hasMore={hasNextPage}
        loadingMore={isFetchingNextPage}
        moreError={list.isFetchNextPageError ? list.error : null}
        onLoadMore={() => void fetchNextPage()}
        onRetry={() => void list.refetch()}
        noProjects={noProjects}
        // Am Handy sind Liste und Detail je die ganze Seite: Ist ein Eintrag geöffnet, steht nur er da.
        className={cn("w-full lg:w-[340px] lg:shrink-0 lg:border-r", chosen && "max-lg:hidden")}
      />
      <div className={cn("flex min-h-0 min-w-0 flex-1 flex-col", !chosen && "max-lg:hidden")}>
        {archived && (
          <div className="flex flex-wrap items-center gap-2 border-b px-4 py-2 text-sm lg:px-6">
            <span aria-live="polite">{t("inbox.header.archived", { name: archived.name })}</span>
            <Button
              variant="outline"
              size="sm"
              disabled={unarchive.isPending}
              onClick={() => unarchive.mutate(archived)}
            >
              {t("inbox.header.undo")}
            </Button>
            <FormError error={unarchive.error} scope="assetDetail" />
          </div>
        )}
        {detail &&
          (detail.entry.kind === "candidate_set" ? (
            <SetEntry key={detail.entry.assetId} {...detail} />
          ) : (
            <AssetEntry
              key={detail.entry.assetId}
              {...detail}
              mode={mode}
              onModeChange={setChosenMode}
              onDone={done}
            />
          ))}
      </div>
      {/* Kein `role="status"`: Das ist die Rolle der Ladeanzeigen, und die Seite soll fertig keine mehr haben. */}
      <div className="sr-only">
        <p aria-live="polite" aria-atomic="true">
          {entryAnnouncement}
        </p>
        <p aria-live="polite" aria-atomic="true">
          {decision?.message}
        </p>
        <p aria-live="polite" aria-atomic="true">
          {countsAnnouncement}
        </p>
      </div>
    </div>
  );
}
