import { ASSET_TYPES, SEARCH_SORTS, USAGE_STATES, VERSION_STATUSES } from "@kiste/core";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { cn } from "cn";
import { CheckIcon, ChevronDownIcon, SearchIcon, SlidersHorizontalIcon } from "lucide-react";
import { type ComponentProps, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { projectsQuery, tagSuggestionsQuery } from "@/api";
import { Segmented } from "@/components/sets/segmented";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  type AssetSearch,
  activeFilters,
  isPlausibleDay,
  matchOf,
  NO_FILTERS,
  type SearchPatch,
  sortOf,
} from "@/lib/asset-search";
import { useDebounced, useDraft } from "@/lib/hooks";

/** Ein Chip der Leiste: Pille mit Rahmen; mit Wert (`ACTIVE`) in Tinte gefüllt. */
const CHIP =
  "inline-flex h-8 items-center gap-1.5 rounded-full border border-input bg-card px-3 font-medium text-sm outline-none focus-within:ring-3 focus-within:ring-ring/50 max-lg:h-11";
const ACTIVE = "border-primary bg-primary text-primary-foreground";

/** Auswahl als Chip: ein natives `<select>` (auf dem Handy mit dem Auswahldialog des Systems), der gewählte Wert steht im Chip. */
function SelectChip({
  label,
  active,
  className,
  children,
  ...props
}: { label: string; active: boolean } & ComponentProps<"select">) {
  return (
    // Die Auswahl füllt den ganzen Chip: Sie ist das Ziel für den Finger, nicht nur ihr Text.
    <span className={cn(CHIP, "relative px-0", active && ACTIVE, className)}>
      <select
        aria-label={label}
        {...props}
        className="h-full cursor-pointer appearance-none bg-transparent pr-8 pl-3 outline-none max-lg:min-h-11 max-lg:text-base"
      >
        {children}
      </select>
      <ChevronDownIcon
        aria-hidden
        className="pointer-events-none absolute right-2.5 size-3.5 shrink-0"
      />
    </span>
  );
}

/** Ein Schalter als Chip: ein Kästchen mit Beschriftung, gesetzt ist der Chip gefüllt. */
function ToggleChip({
  label,
  checked,
  onChange,
}: {
  label: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <label className={cn(CHIP, "relative cursor-pointer select-none", checked && ACTIVE)}>
      {/* Unsichtbar, aber über dem ganzen Chip: Er bleibt ein Kästchen (Tastatur, Screenreader) und ein Klick trifft es. */}
      <input
        type="checkbox"
        className="absolute inset-0 size-full cursor-pointer opacity-0"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
      />
      {checked && <CheckIcon aria-hidden className="size-3.5" />}
      {label}
    </label>
  );
}

/** Eingabe als Chip: die Bezeichnung vor einem schmalen Feld. */
function InputChip({
  label,
  active,
  className,
  ...props
}: { label: string; active: boolean } & ComponentProps<"input">) {
  return (
    <label className={cn(CHIP, active && "border-primary")}>
      <span className="text-muted-foreground">{label}</span>
      <input
        aria-label={label}
        {...props}
        className={cn(
          "h-full w-24 min-w-0 bg-transparent outline-none placeholder:text-muted-foreground max-lg:min-h-11 max-lg:text-base",
          className,
        )}
      />
    </label>
  );
}

/**
 * Suchfeld („Was brauchst du?“), Facetten als Chips und Sortierung der Bibliothek. Alles steht in `search` (der Adresse);
 * `onChange` bekommt nur die Änderung. Texte werden nach kurzer Ruhe übernommen, Auswahlen sofort. Daten ebenso (auch eine
 * Wahl im Kalender des Browsers gilt, ohne das Feld zu verlassen), solange das Jahr plausibel ist; ein halb getipptes Jahr
 * wartet auf das Verlassen des Feldes oder Enter. Auf dem Handy liegen die Chips hinter einer Schaltfläche, ab `md` immer
 * offen. Mit `inProject` (die Projektseite) entfallen die Facetten Projekt und Art.
 */
export function AssetFilters({
  search,
  onChange,
  inProject = false,
  searchFieldId,
  onArrowDown,
}: {
  search: AssetSearch;
  onChange: (patch: SearchPatch) => void;
  /** Die Projektseite hat das Projekt in der Adresse und für Sets einen Reiter. */
  inProject?: boolean;
  /** `id` des Suchfelds, damit ⌘K es fokussieren kann. */
  searchFieldId?: string;
  /** Pfeil nach unten im Suchfeld: der Weg zu den Treffern. */
  onArrowDown?: () => void;
}) {
  const { t } = useTranslation();
  const panelId = useId();
  const hintId = useId();
  const tagListId = useId();
  const [open, setOpen] = useState(false);
  const [tagTouched, setTagTouched] = useState(false);
  const projects = useQuery({ ...projectsQuery, enabled: !inProject });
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
  const { draft } = texts;
  const editDay = (patch: { from: string } | { to: string }) => {
    const value = "from" in patch ? patch.from : patch.to;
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
  const active = activeFilters(search);
  // Ein Set hat keinen Status (ADR 0006): Bei „Art → Sets“ entfällt das Feld.
  const sets = search.kind === "candidate_set";
  // „Alle Wörter“ gibt es erst, wenn es mehr als ein Wort gibt.
  const words = (search.q ?? "").split(/\s+/).filter(Boolean).length;
  // Das Projekt der Adresse bleibt wählbar, auch wenn es archiviert oder unbekannt ist.
  const projectOptions = (projects.data ?? []).filter(
    (project) => !project.archivedAt || project.slug === search.project,
  );
  const unknownProject =
    search.project && !projectOptions.some((project) => project.slug === search.project);

  return (
    // biome-ignore lint/a11y/useSemanticElements: <search> kennt nicht jeder Browser (und jsdom nicht)
    <form
      role="search"
      aria-label={t("assets.filters.label")}
      className="mb-4 grid gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        texts.flush();
      }}
    >
      <div className="flex gap-2">
        <div className="relative min-w-0 flex-1">
          <SearchIcon
            aria-hidden
            className="pointer-events-none absolute top-1/2 left-4 size-5 -translate-y-1/2 text-muted-foreground"
          />
          <Input
            id={searchFieldId}
            type="search"
            name="q"
            value={draft.q}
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
            placeholder={t("assets.filters.qPlaceholder")}
            aria-label={t("assets.filters.q")}
            aria-describedby={hintId}
            enterKeyHint="search"
            autoComplete="off"
            className="h-12 rounded-xl border-primary pl-11 font-medium text-base lg:text-lg"
          />
        </div>
        <Button
          type="button"
          variant="outline"
          className="h-12 shrink-0 md:hidden"
          aria-expanded={open}
          aria-controls={panelId}
          onClick={() => setOpen(!open)}
        >
          <SlidersHorizontalIcon />
          {active > 0
            ? t("assets.filters.toggleActive", { count: active })
            : t("assets.filters.toggle")}
        </Button>
      </div>
      <p id={hintId} className="text-muted-foreground text-xs">
        {t("library.searchHint")}
      </p>
      <div
        id={panelId}
        className={cn(open ? "flex" : "hidden", "flex-wrap items-center gap-2 md:flex")}
      >
        {words > 1 && (
          <ToggleChip
            label={t("library.allWords")}
            checked={matchOf(search) === "all"}
            onChange={(all) => onChange({ match: all ? "all" : undefined })}
          />
        )}
        {!inProject && (
          <SelectChip
            label={t("assets.filters.kind")}
            active={search.kind !== undefined}
            value={search.kind ?? ""}
            onChange={(e) => onChange({ kind: e.target.value })}
          >
            <option value="">{t("library.kindAny")}</option>
            <option value="asset">{t("assets.filters.kindAsset")}</option>
            <option value="candidate_set">{t("assets.filters.kindSet")}</option>
          </SelectChip>
        )}
        <SelectChip
          label={t("assets.filters.type")}
          active={search.type !== undefined}
          value={search.type ?? ""}
          onChange={(e) => onChange({ type: e.target.value })}
        >
          <option value="">{t("assets.filters.anyType")}</option>
          {ASSET_TYPES.map((type) => (
            <option key={type} value={type}>
              {t(`assets.type.${type}`)}
            </option>
          ))}
        </SelectChip>
        {!sets && (
          <SelectChip
            label={t("assets.filters.status")}
            active={search.status !== undefined}
            value={search.status ?? ""}
            onChange={(e) => onChange({ status: e.target.value })}
          >
            <option value="">{t("assets.filters.anyStatus")}</option>
            {VERSION_STATUSES.map((status) => (
              <option key={status} value={status}>
                {t(`assets.status.${status}`)}
              </option>
            ))}
          </SelectChip>
        )}
        {!sets && (
          <SelectChip
            label={t("assets.filters.inGame")}
            active={search.inGame !== undefined}
            value={search.inGame ?? ""}
            onChange={(e) => onChange({ inGame: e.target.value })}
          >
            <option value="">{t("assets.filters.anyInGame")}</option>
            {USAGE_STATES.map((state) => (
              <option key={state} value={state}>
                {t(`assets.filters.inGameState.${state}`)}
              </option>
            ))}
          </SelectChip>
        )}
        {!inProject && (
          <SelectChip
            label={t("library.project")}
            active={search.project !== undefined}
            value={search.project ?? ""}
            onChange={(e) => onChange({ project: e.target.value })}
          >
            <option value="">{t("library.allProjects")}</option>
            {unknownProject && <option value={search.project}>{search.project}</option>}
            {projectOptions.map((project) => (
              <option key={project.id} value={project.slug}>
                {project.name}
              </option>
            ))}
          </SelectChip>
        )}
        <InputChip
          label={t("assets.filters.tag")}
          active={draft.tag !== ""}
          className="w-36"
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
        <InputChip
          label={t("assets.filters.creator")}
          active={draft.creator !== ""}
          value={draft.creator}
          onChange={(e) => texts.edit({ creator: e.target.value })}
          onBlur={texts.flush}
          placeholder={t("assets.filters.creatorPlaceholder")}
          autoComplete="off"
          autoCapitalize="none"
        />
        <InputChip
          label={t("assets.filters.from")}
          active={draft.from !== ""}
          className="w-34"
          type="date"
          value={draft.from}
          max={draft.to}
          // Beim Tippen ergibt schon „0002“ im Jahr ein gültiges Datum: Es wartet auf das Verlassen (siehe `isPlausibleDay`).
          onChange={(e) => editDay({ from: e.target.value })}
          onBlur={texts.flush}
        />
        <InputChip
          label={t("assets.filters.to")}
          active={draft.to !== ""}
          className="w-34"
          type="date"
          value={draft.to}
          min={draft.from}
          onChange={(e) => editDay({ to: e.target.value })}
          onBlur={texts.flush}
        />
        <ToggleChip
          label={t("assets.filters.openComments")}
          checked={search.openComments === true}
          onChange={(on) => onChange({ openComments: on || undefined })}
        />
        <ToggleChip
          label={t("library.hideRejected")}
          // Wer den Status „Verworfen“ wählt, sieht sie ohnehin: Die Wahl gilt dann nicht (siehe `AssetBrowser`).
          checked={search.withRejected !== true && search.status !== "rejected"}
          onChange={(hide) => onChange({ withRejected: hide ? undefined : true })}
        />
        <ToggleChip
          label={t("assets.filters.archived")}
          checked={search.archived === true}
          onChange={(on) => onChange({ archived: on || undefined })}
        />
        <ToggleChip
          label={t("assets.filters.deletionSuggested")}
          checked={search.deletionSuggested === true}
          onChange={(on) => onChange({ deletionSuggested: on || undefined })}
        />
        <ToggleChip
          label={t("assets.filters.trash")}
          checked={search.trash === true}
          onChange={(on) => onChange({ trash: on || undefined })}
        />
        {active > 0 && (
          <Button type="button" variant="ghost" size="sm" onClick={() => onChange(NO_FILTERS)}>
            {t("assets.filters.reset")}
          </Button>
        )}
        <div className="flex items-center gap-2 md:ml-auto">
          <SelectChip
            label={t("assets.filters.sort")}
            active={false}
            value={sortOf(search)}
            onChange={(e) => onChange({ sort: e.target.value })}
          >
            {SEARCH_SORTS.map((sort) => (
              // Relevanz braucht einen Suchbegriff, sonst lehnt der Server die Abfrage ab.
              <option key={sort} value={sort} disabled={sort === "relevance" && !search.q}>
                {t(`assets.sort.${sort}`)}
              </option>
            ))}
          </SelectChip>
          <Segmented
            label={t("library.view.label")}
            options={[
              { value: "list", label: t("library.view.list") },
              { value: "grid", label: t("library.view.grid") },
            ]}
            value={search.view ?? "grid"}
            onChange={(view) => onChange({ view: view === "list" ? "list" : undefined })}
          />
        </div>
      </div>
    </form>
  );
}
