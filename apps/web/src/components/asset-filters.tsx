import type { Project } from "@kiste/api";
import { ASSET_TYPES, SEARCH_SORTS, USAGE_STATES, VERSION_STATUSES } from "@kiste/core";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import {
  ChevronDownIcon,
  LayoutGridIcon,
  ListIcon,
  SearchIcon,
  SlidersHorizontalIcon,
  XIcon,
} from "lucide-react";
import { type KeyboardEvent, type ReactNode, useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { projectsQuery, tagSuggestionsQuery } from "@/api";
import { Crate } from "@/components/crate";
import { PhoneSheet } from "@/components/phone-sheet";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { SegmentedControl } from "@/components/ui/segmented-control";
import {
  type AssetSearch,
  isPlausibleDay,
  matchOf,
  NO_FILTERS,
  type SearchPatch,
  sortOf,
} from "@/lib/asset-search";
import { useDebounced, useDraft, useFocusReturn, useWide } from "@/lib/hooks";
import { SEARCH_SHORTCUT } from "@/lib/nav";
import { cn } from "@/lib/utils";

/** Die Texte der Suche, die erst nach kurzer Ruhe gelten (Suchbegriff, Tag, Ersteller, Zeitraum). */
type Texts = { q: string; tag: string; creator: string; from: string; to: string };
type Drafts = ReturnType<typeof useDraft<Texts>>;

/** Wählbar sind die Projekte, die nicht archiviert sind, und das Projekt der Adresse, auch wenn es archiviert oder unbekannt ist. */
function projectChoices(projects: readonly Project[] | undefined, current: string | undefined) {
  const options = (projects ?? []).filter(
    (project) => !project.archivedAt || project.slug === current,
  );
  const unknown = current && !options.some((project) => project.slug === current);
  return { options, unknown };
}

/** Ein Schalter des Popovers: ein Kästchen in Gestalt eines Schiebers; die Beschriftung ist sein Name. */
function Toggle({
  label,
  checked,
  onChange,
}: {
  label: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <label className="relative flex min-h-9 cursor-pointer items-center justify-between gap-3 text-muted-foreground has-checked:text-foreground max-lg:min-h-11">
      <span>{label}</span>
      {/* Unsichtbar über dem Schieber: Es bleibt ein Kästchen für Tastatur und Screenreader. */}
      <input
        type="checkbox"
        className="peer absolute inset-0 size-full cursor-pointer opacity-0"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
      />
      <span
        aria-hidden
        className="relative h-5 w-9 shrink-0 rounded-pill bg-input transition-colors duration-120 peer-checked:bg-signal peer-focus-visible:ring-3 peer-focus-visible:ring-ring peer-focus-visible:ring-offset-2 peer-focus-visible:ring-offset-popover peer-checked:*:translate-x-4 motion-reduce:transition-none"
      >
        <span className="absolute top-0.5 left-0.5 size-4 rounded-full bg-white shadow-sm transition-transform duration-120 motion-reduce:transition-none" />
      </span>
    </label>
  );
}

/** Ein Abschnitt des Popovers mit Überschrift. */
function Group({ title, wide, children }: { title: string; wide?: boolean; children: ReactNode }) {
  return (
    <section className={cn("grid content-start gap-2", wide && "sm:col-span-2")}>
      <h3 className="font-semibold text-muted-foreground text-xs">{title}</h3>
      {children}
    </section>
  );
}

/**
 * Alle Filter der Bibliothek (Popover am Rechner, Blatt auf dem Handy): Art, Typ, Status und Im Spiel als Umschalter,
 * Projekt als Auswahlliste, Tag, Ersteller und Zeitraum als Felder, dazu die Schalter. Auswahlen gelten sofort, Texte nach
 * kurzer Ruhe (`texts`), Enter übernimmt sie gleich.
 */
function FilterPanel({
  search,
  onChange,
  texts,
}: {
  search: AssetSearch;
  onChange: (patch: SearchPatch) => void;
  texts: Drafts;
}) {
  const { t } = useTranslation();
  const tagListId = useId();
  const [tagTouched, setTagTouched] = useState(false);
  const projects = useQuery(projectsQuery);
  const { draft } = texts;
  const editDay = (patch: { from: string } | { to: string }) => {
    const value = "from" in patch ? patch.from : patch.to;
    // Beim Tippen ergibt schon „0002“ im Jahr ein gültiges Datum: Es wartet auf das Verlassen (siehe `isPlausibleDay`).
    if (isPlausibleDay(value)) texts.edit(patch);
    else texts.hold(patch);
  };
  // Vorschläge erst, wenn das Feld benutzt wird, und nicht bei jedem Tastendruck.
  const prefix = useDebounced(draft.tag.trim().toLowerCase());
  const suggestions = useQuery({
    ...tagSuggestionsQuery(prefix),
    enabled: tagTouched,
    placeholderData: keepPreviousData,
  });
  // Ein Set hat keinen Status und keinen Zustand im Spiel (ADR 0006): Bei „Art → Sets“ entfallen sie.
  const sets = search.kind === "candidate_set";
  // „Alle Wörter“ gibt es erst, wenn es mehr als ein Wort gibt.
  const words = (search.q ?? "").split(/\s+/).filter(Boolean).length;
  const { options, unknown } = projectChoices(projects.data, search.project);

  return (
    <form
      className="grid gap-x-6 gap-y-4 sm:grid-cols-2"
      onSubmit={(e) => {
        e.preventDefault();
        texts.flush();
      }}
    >
      <Group title={t("assets.filters.kind")}>
        <SegmentedControl
          label={t("assets.filters.kind")}
          options={[
            { value: "any", label: t("library.kindAny") },
            { value: "asset", label: t("assets.filters.kindAsset") },
            { value: "candidate_set", label: t("assets.filters.kindSet") },
          ]}
          value={search.kind ?? "any"}
          onChange={(kind) => onChange({ kind })}
        />
      </Group>
      <Group title={t("assets.filters.type")}>
        <SegmentedControl
          label={t("assets.filters.type")}
          options={[
            { value: "any", label: t("assets.filters.anyType") },
            ...ASSET_TYPES.map((type) => ({ value: type, label: t(`assets.type.${type}`) })),
          ]}
          value={search.type ?? "any"}
          onChange={(type) => onChange({ type })}
        />
      </Group>
      {!sets && (
        <Group title={t("assets.filters.status")}>
          <SegmentedControl
            label={t("assets.filters.status")}
            options={[
              { value: "any", label: t("assets.filters.anyStatus") },
              ...VERSION_STATUSES.map((status) => ({
                value: status,
                label: t(`assets.status.${status}`),
              })),
            ]}
            value={search.status ?? "any"}
            onChange={(status) => onChange({ status })}
          />
        </Group>
      )}
      {!sets && (
        <Group title={t("assets.filters.inGame")}>
          <SegmentedControl
            label={t("assets.filters.inGame")}
            options={[
              { value: "any", label: t("assets.filters.anyInGame") },
              ...USAGE_STATES.map((state) => ({
                value: state,
                label: t(`assets.filters.inGameState.${state}`),
              })),
            ]}
            value={search.inGame ?? "any"}
            onChange={(inGame) => onChange({ inGame })}
          />
        </Group>
      )}
      <Group title={t("library.project")}>
        <select
          aria-label={t("library.project")}
          value={search.project ?? ""}
          onChange={(e) => onChange({ project: e.target.value })}
          className="h-9 w-full min-w-0 cursor-pointer rounded-field border border-input bg-card px-3 outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring max-lg:min-h-11 max-lg:text-base"
        >
          <option value="">{t("library.allProjects")}</option>
          {unknown && <option value={search.project}>{search.project}</option>}
          {options.map((project) => (
            <option key={project.id} value={project.slug}>
              {project.name}
            </option>
          ))}
        </select>
      </Group>
      <Group title={t("assets.filters.creator")}>
        <Input
          aria-label={t("assets.filters.creator")}
          value={draft.creator}
          onChange={(e) => texts.edit({ creator: e.target.value })}
          onBlur={texts.flush}
          placeholder={t("assets.filters.creatorPlaceholder")}
          autoComplete="off"
          autoCapitalize="none"
        />
      </Group>
      <Group title={t("assets.filters.tag")}>
        <Input
          aria-label={t("assets.filters.tag")}
          value={draft.tag}
          onChange={(e) => texts.edit({ tag: e.target.value })}
          onFocus={() => setTagTouched(true)}
          onBlur={texts.flush}
          list={tagListId}
          placeholder={t("assets.filters.tagPlaceholder")}
          autoComplete="off"
          autoCapitalize="none"
        />
        <datalist id={tagListId}>
          {suggestions.data?.map((tag) => (
            <option
              key={tag.name}
              value={tag.name}
              label={t("assets.filters.tagCount", { count: tag.count })}
            />
          ))}
        </datalist>
      </Group>
      <Group title={t("library.filters.created")}>
        <div className="grid grid-cols-2 gap-2">
          <Input
            type="date"
            aria-label={t("assets.filters.from")}
            value={draft.from}
            max={draft.to}
            onChange={(e) => editDay({ from: e.target.value })}
            onBlur={texts.flush}
          />
          <Input
            type="date"
            aria-label={t("assets.filters.to")}
            value={draft.to}
            min={draft.from}
            onChange={(e) => editDay({ to: e.target.value })}
            onBlur={texts.flush}
          />
        </div>
      </Group>
      <Group title={t("library.filters.more")} wide>
        <div className="grid gap-x-6 sm:grid-cols-2">
          {words > 1 && (
            <Toggle
              label={t("library.allWords")}
              checked={matchOf(search) === "all"}
              onChange={(all) => onChange({ match: all ? "all" : undefined })}
            />
          )}
          <Toggle
            label={t("assets.filters.openComments")}
            checked={search.openComments === true}
            onChange={(on) => onChange({ openComments: on || undefined })}
          />
          <Toggle
            label={t("library.hideRejected")}
            // Wer den Status „Verworfen“ wählt, sieht sie ohnehin: Die Wahl gilt dann nicht (siehe `AssetBrowser`).
            checked={search.withRejected !== true && search.status !== "rejected"}
            onChange={(hide) => onChange({ withRejected: hide ? undefined : true })}
          />
          <Toggle
            label={t("assets.filters.archived")}
            checked={search.archived === true}
            onChange={(on) => onChange({ archived: on || undefined })}
          />
          <Toggle
            label={t("assets.filters.deletionSuggested")}
            checked={search.deletionSuggested === true}
            onChange={(on) => onChange({ deletionSuggested: on || undefined })}
          />
          <Toggle
            label={t("assets.filters.trash")}
            checked={search.trash === true}
            onChange={(on) => onChange({ trash: on || undefined })}
          />
        </div>
      </Group>
      {/* Enter in einem Feld übernimmt den Text sofort (unsichtbar: Die Felder gelten auch ohne). */}
      <button type="submit" hidden tabIndex={-1} />
    </form>
  );
}

/** Ein aktiver Filter als Chip: Der Wert steht darauf, ein Klick entfernt ihn. */
type Chip = { key: string; group?: string; label: ReactNode; text: string; remove: SearchPatch };

/** Die Chips der aktiven Filter, in der Reihenfolge des Popovers; „Verworfene ausblenden“ und „alle Wörter“ nur, wenn sie vom Standard abweichen. */
function useChips(search: AssetSearch): Chip[] {
  const { t, i18n } = useTranslation();
  const projects = useQuery(projectsQuery);
  const day = (value: string) =>
    new Date(`${value}T00:00:00Z`).toLocaleDateString(i18n.resolvedLanguage, {
      timeZone: "UTC",
      dateStyle: "medium",
    });
  const chips: Chip[] = [];
  const add = (key: string, group: string | undefined, text: string, remove: SearchPatch) =>
    chips.push({ key, group, label: text, text, remove });

  if (search.project) {
    const project = projects.data?.find((p) => p.slug === search.project);
    const name = project?.name ?? search.project;
    chips.push({
      key: "project",
      group: t("library.project"),
      text: name,
      label: (
        <>
          <Crate color={project?.color} size="xs" />
          {name}
        </>
      ),
      remove: { project: undefined },
    });
  }
  if (search.kind) {
    const kind = search.kind === "asset" ? "kindAsset" : "kindSet";
    add("kind", t("assets.filters.kind"), t(`assets.filters.${kind}`), { kind: undefined });
  }
  if (search.type) {
    add("type", t("assets.filters.type"), t(`assets.type.${search.type}`), { type: undefined });
  }
  if (search.status) {
    add("status", t("assets.filters.status"), t(`assets.status.${search.status}`), {
      status: undefined,
    });
  }
  if (search.inGame) {
    add("inGame", undefined, t(`assets.filters.inGameState.${search.inGame}`), {
      inGame: undefined,
    });
  }
  if (search.tag) add("tag", t("assets.filters.tag"), search.tag, { tag: undefined });
  if (search.creator) {
    add("creator", t("assets.filters.creator"), search.creator, { creator: undefined });
  }
  if (search.from || search.to) {
    const text =
      search.from && search.to
        ? t("library.chips.range", { from: day(search.from), to: day(search.to) })
        : search.from
          ? t("library.chips.since", { from: day(search.from) })
          : t("library.chips.until", { to: day(search.to ?? "") });
    add("range", t("library.filters.created"), text, { from: undefined, to: undefined });
  }
  if (search.q && matchOf(search) === "all") {
    add("match", undefined, t("library.chips.allWords"), { match: undefined });
  }
  if (search.openComments) {
    add("openComments", undefined, t("assets.filters.openComments"), {
      openComments: undefined,
    });
  }
  if (search.withRejected) {
    add("withRejected", undefined, t("library.chips.withRejected"), { withRejected: undefined });
  }
  if (search.archived) {
    add("archived", undefined, t("library.chips.archived"), { archived: undefined });
  }
  if (search.deletionSuggested) {
    add("deletionSuggested", undefined, t("assets.filters.deletionSuggested"), {
      deletionSuggested: undefined,
    });
  }
  if (search.trash) add("trash", undefined, t("assets.filters.trash"), { trash: undefined });
  return chips;
}

/** Die Sortierung als Menü: Der Knopf nennt die gewählte. Relevanz braucht einen Suchbegriff, sonst lehnt der Server ab. */
function SortMenu({
  search,
  onChange,
}: {
  search: AssetSearch;
  onChange: (patch: SearchPatch) => void;
}) {
  const { t } = useTranslation();
  const current = t(`assets.sort.${sortOf(search)}`);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          aria-label={t("library.sortBy", { sort: current })}
          data-icon="inline-end"
        >
          {current}
          <ChevronDownIcon aria-hidden />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-auto min-w-52">
        <DropdownMenuLabel>{t("assets.filters.sort")}</DropdownMenuLabel>
        <DropdownMenuRadioGroup value={sortOf(search)} onValueChange={(sort) => onChange({ sort })}>
          {SEARCH_SORTS.map((sort) => (
            <DropdownMenuRadioItem
              key={sort}
              value={sort}
              disabled={sort === "relevance" && !search.q}
            >
              {t(`assets.sort.${sort}`)}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Die Elemente, die ein Blatt-Dialog per Tab erreicht (für den Umlauf am Rand). */
const FOCUSABLE =
  "a[href], button:not([disabled]), input:not([disabled]):not([type=hidden]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex='-1'])";

/**
 * Das Blatt der Filter auf dem Handy (`PhoneSheet`) als modaler Dialog: Der Fokus geht beim Öffnen auf die Überschrift,
 * bleibt im Blatt (Tab läuft am Rand um), `Esc` und „Fertig“ schließen es, danach steht er wieder auf dem Knopf „Filter“.
 */
function FilterSheet({
  id,
  onClose,
  children,
}: {
  id: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const titleId = useId();
  const dialog = useRef<HTMLDivElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(() => title.current?.focus(), []);

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onClose();
      return;
    }
    if (event.key !== "Tab" || !dialog.current) return;
    const items = [...dialog.current.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(
      (item) => item.getClientRects().length > 0,
    );
    const first = items[0];
    const last = items.at(-1);
    const active = document.activeElement;
    if (event.shiftKey && (active === first || active === title.current)) {
      event.preventDefault();
      last?.focus();
    } else if (!event.shiftKey && active === last) {
      event.preventDefault();
      first?.focus();
    }
  }

  return (
    <PhoneSheet id={id} label={t("assets.filters.toggle")}>
      <div
        ref={dialog}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        onKeyDown={onKeyDown}
        className="grid gap-4"
      >
        {/* Der Kopf bleibt stehen, wenn das Blatt scrollt: „Fertig“ ist so immer mit dem Daumen erreichbar. Er deckt das
            Polster des Blatts oben mit ab (`-mt-4 pt-4`). */}
        <div className="sticky top-0 z-10 -mx-1 -mt-4 flex items-center gap-2 bg-card px-1 pt-4 pb-2">
          <h2
            ref={title}
            id={titleId}
            tabIndex={-1}
            className="flex-1 font-bold font-heading text-lg outline-none"
          >
            {t("assets.filters.toggle")}
          </h2>
          <Button type="button" onClick={onClose}>
            {t("library.filters.done")}
          </Button>
        </div>
        {children}
      </div>
    </PhoneSheet>
  );
}

/**
 * Kopf der Bibliothek (ADR 0029, Abschnitt 6): zuerst das Suchfeld („Was brauchst du?“), darunter der Knopf „Filter“ mit
 * der Zahl der aktiven Filter, die aktiven Filter als Chips (einzeln entfernbar), rechts Sortierung (Menü) und Ansicht
 * (Liste oder Raster). Der Knopf „Filter“ öffnet am Rechner ein Popover, auf dem Handy ein Blatt mit denselben Filtern.
 * Alles steht in `search` (der Adresse); `onChange` bekommt nur die Änderung. Texte werden nach kurzer Ruhe übernommen,
 * Auswahlen sofort; geht das Popover oder Blatt zu, gelten angefangene Texte sofort.
 */
export function AssetFilters({
  search,
  onChange,
  searchFieldId,
  onArrowDown,
}: {
  search: AssetSearch;
  onChange: (patch: SearchPatch) => void;
  /** `id` des Suchfelds, damit ⌘K es fokussieren kann. */
  searchFieldId?: string;
  /** Pfeil nach unten im Suchfeld: der Weg zu den Treffern. */
  onArrowDown?: () => void;
}) {
  const { t } = useTranslation();
  const hintId = useId();
  const panelId = useId();
  const wide = useWide();
  const [open, setOpen] = useState(false);
  const filterButton = useRef<HTMLButtonElement>(null);
  const texts = useDraft(
    {
      q: search.q ?? "",
      tag: search.tag ?? "",
      creator: search.creator ?? "",
      from: search.from ?? "",
      to: search.to ?? "",
    },
    onChange,
  );
  const chips = useChips(search);
  // Die Zahl am Knopf zählt die Chips ohne das Projekt (es ist kein Filter, siehe `AssetSearch.project`): Der Zeitraum
  // ist einer, „alle Wörter“ zählt mit. „Filter zurücksetzen“ folgt derselben Zahl und nimmt auch „alle Wörter“ zurück.
  const count = chips.filter((chip) => chip.key !== "project").length;
  // Das Blatt gibt den Fokus selbst zurück; das Popover tut es über Radix.
  useFocusReturn(open && !wide, filterButton);

  function setPanel(next: boolean) {
    if (!next) texts.flush();
    setOpen(next);
  }
  function remove(chip: Chip) {
    onChange(chip.remove);
    // Der Chip verschwindet: Der Fokus geht auf den Knopf „Filter“ statt an den Seitenanfang.
    filterButton.current?.focus();
  }

  const button = (
    <Button
      ref={filterButton}
      type="button"
      variant="outline"
      aria-expanded={open}
      aria-controls={open ? panelId : undefined}
      aria-haspopup="dialog"
      onClick={wide ? undefined : () => setPanel(!open)}
    >
      <SlidersHorizontalIcon aria-hidden />
      {count > 0 ? t("assets.filters.toggleActive", { count }) : t("assets.filters.toggle")}
    </Button>
  );
  const panel = <FilterPanel search={search} onChange={onChange} texts={texts} />;

  return (
    <>
      {/* biome-ignore lint/a11y/useSemanticElements: <search> kennt nicht jeder Browser (und jsdom nicht) */}
      <form
        role="search"
        aria-label={t("assets.filters.label")}
        className="mb-4 grid gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          texts.flush();
        }}
      >
        <div className="relative">
          <SearchIcon
            aria-hidden
            className="pointer-events-none absolute top-1/2 left-4 size-5 -translate-y-1/2 text-muted-foreground"
          />
          <Input
            id={searchFieldId}
            type="search"
            name="q"
            value={texts.draft.q}
            onChange={(e) => texts.edit({ q: e.target.value })}
            onBlur={texts.flush}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown" && onArrowDown) {
                // Der Text gilt, bevor die Treffer den Fokus bekommen.
                texts.flush();
                e.preventDefault();
                onArrowDown();
              }
            }}
            placeholder={t(wide ? "library.searchPlaceholder" : "library.searchPlaceholderShort")}
            aria-label={t("assets.filters.q")}
            aria-describedby={hintId}
            enterKeyHint="search"
            autoComplete="off"
            className="h-13 rounded-field border-primary pl-12 font-medium text-base lg:pr-16 lg:text-lg"
          />
          {searchFieldId && (
            <kbd
              aria-hidden
              className="mono pointer-events-none absolute top-1/2 right-4 -translate-y-1/2 rounded-md border bg-secondary px-1.5 py-0.5 text-muted-foreground text-xs max-lg:hidden"
            >
              {SEARCH_SHORTCUT}
            </kbd>
          )}
        </div>
        <p id={hintId} className="sr-only">
          {t("library.searchHint")}
        </p>
        <div className="flex flex-wrap items-center gap-2">
          {wide ? (
            <Popover open={open} onOpenChange={setPanel}>
              <PopoverTrigger asChild>{button}</PopoverTrigger>
              <PopoverContent
                id={panelId}
                aria-label={t("assets.filters.toggle")}
                className="w-[min(44rem,calc(100vw-2rem))] p-5"
              >
                {panel}
              </PopoverContent>
            </Popover>
          ) : (
            button
          )}
          {chips.length > 0 && (
            <ul aria-label={t("library.chips.label")} className="contents">
              {chips.map((chip) => (
                <li key={chip.key} className="flex">
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    data-icon="inline-end"
                    className="h-8 max-w-64 rounded-pill pl-3 font-semibold"
                    aria-label={t("library.chips.remove", {
                      label: chip.group ? `${chip.group}: ${chip.text}` : chip.text,
                    })}
                    onClick={() => remove(chip)}
                  >
                    <span className="flex min-w-0 items-center gap-1.5 truncate">{chip.label}</span>
                    <XIcon aria-hidden />
                  </Button>
                </li>
              ))}
            </ul>
          )}
          {count > 0 && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => onChange({ ...NO_FILTERS, match: undefined })}
            >
              {t("assets.filters.reset")}
            </Button>
          )}
          <div className="ml-auto flex items-center gap-2">
            <SortMenu search={search} onChange={onChange} />
            <SegmentedControl
              label={t("library.view.label")}
              options={[
                {
                  value: "list",
                  label: (
                    <>
                      <ListIcon aria-hidden />
                      {t("library.view.list")}
                    </>
                  ),
                },
                {
                  value: "grid",
                  label: (
                    <>
                      <LayoutGridIcon aria-hidden />
                      {t("library.view.grid")}
                    </>
                  ),
                },
              ]}
              value={search.view ?? "grid"}
              onChange={(view) => onChange({ view: view === "list" ? "list" : undefined })}
            />
          </div>
        </div>
      </form>
      {!wide && open && (
        <FilterSheet id={panelId} onClose={() => setPanel(false)}>
          {panel}
        </FilterSheet>
      )}
    </>
  );
}
