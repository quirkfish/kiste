import { ASSET_TYPES, SEARCH_SORTS, VERSION_STATUSES } from "@kiste/core";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { cn } from "cn";
import { SlidersHorizontalIcon } from "lucide-react";
import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { tagSuggestionsQuery } from "@/api";
import { Field, SelectField } from "@/components/form";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  type AssetSearch,
  activeFilters,
  isPlausibleDay,
  NO_FILTERS,
  type SearchPatch,
  sortOf,
} from "@/lib/asset-search";
import { useDebounced, useDraft } from "@/lib/hooks";

/**
 * Suchfeld, Filter und Sortierung der Asset-Ansicht. Alles steht in `search` (der Adresse); `onChange`
 * bekommt nur die Änderung. Texte werden nach kurzer Ruhe übernommen, Auswahlen sofort. Daten ebenso (auch eine Wahl im
 * Kalender des Browsers gilt, ohne das Feld zu verlassen), solange das Jahr plausibel ist; ein halb getipptes Jahr wartet
 * auf das Verlassen des Feldes oder Enter. Auf dem Handy liegen die Filter hinter einer Schaltfläche, ab `md` immer offen.
 */
export function AssetFilters({
  search,
  onChange,
  showKind = false,
  searchFieldId,
}: {
  search: AssetSearch;
  onChange: (patch: SearchPatch) => void;
  /** Den Filter „Art“ anbieten (Assets oder Kandidaten-Sets). */
  showKind?: boolean;
  /** `id` des Suchfelds, damit ⌘K es fokussieren kann. */
  searchFieldId?: string;
}) {
  const { t } = useTranslation();
  const panelId = useId();
  const tagListId = useId();
  const [open, setOpen] = useState(false);
  const [tagTouched, setTagTouched] = useState(false);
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
  // Ein Set hat keinen Status (ADR 0006): Bei „Art → Sets“ entfällt das Feld, und eine Spalte weniger bleibt.
  const sets = search.kind === "candidate_set";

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
        <Input
          id={searchFieldId}
          type="search"
          name="q"
          value={draft.q}
          onChange={(e) => texts.edit({ q: e.target.value })}
          onBlur={texts.flush}
          placeholder={t("assets.filters.qPlaceholder")}
          aria-label={t("assets.filters.q")}
          enterKeyHint="search"
          autoComplete="off"
        />
        <Button
          type="button"
          variant="outline"
          className="shrink-0 md:hidden"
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
      <div
        id={panelId}
        className={cn(
          open ? "grid" : "hidden",
          "grid-cols-2 items-end gap-3 md:grid md:grid-cols-3 lg:grid-cols-4",
          showKind && !sets ? "xl:grid-cols-8" : "xl:grid-cols-7",
        )}
      >
        {showKind && (
          <SelectField
            label={t("assets.filters.kind")}
            value={search.kind ?? ""}
            onChange={(e) => onChange({ kind: e.target.value })}
          >
            <option value="">{t("assets.filters.kindAsset")}</option>
            <option value="candidate_set">{t("assets.filters.kindSet")}</option>
          </SelectField>
        )}
        <SelectField
          label={t("assets.filters.type")}
          value={search.type ?? ""}
          onChange={(e) => onChange({ type: e.target.value })}
        >
          <option value="">{t("assets.filters.anyType")}</option>
          {ASSET_TYPES.map((type) => (
            <option key={type} value={type}>
              {t(`assets.type.${type}`)}
            </option>
          ))}
        </SelectField>
        {!sets && (
          <SelectField
            label={t("assets.filters.status")}
            value={search.status ?? ""}
            onChange={(e) => onChange({ status: e.target.value })}
          >
            <option value="">{t("assets.filters.anyStatus")}</option>
            {VERSION_STATUSES.map((status) => (
              <option key={status} value={status}>
                {t(`assets.status.${status}`)}
              </option>
            ))}
          </SelectField>
        )}
        <Field
          label={t("assets.filters.tag")}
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
        <Field
          label={t("assets.filters.creator")}
          value={draft.creator}
          onChange={(e) => texts.edit({ creator: e.target.value })}
          onBlur={texts.flush}
          placeholder={t("assets.filters.creatorPlaceholder")}
          autoComplete="off"
          autoCapitalize="none"
        />
        <Field
          label={t("assets.filters.from")}
          type="date"
          value={draft.from}
          max={draft.to}
          // Beim Tippen ergibt schon „0002“ im Jahr ein gültiges Datum: Es wartet auf das Verlassen (siehe `isPlausibleDay`).
          onChange={(e) => editDay({ from: e.target.value })}
          onBlur={texts.flush}
        />
        <Field
          label={t("assets.filters.to")}
          type="date"
          value={draft.to}
          min={draft.from}
          onChange={(e) => editDay({ to: e.target.value })}
          onBlur={texts.flush}
        />
        <SelectField
          label={t("assets.filters.sort")}
          value={sortOf(search)}
          onChange={(e) => onChange({ sort: e.target.value })}
        >
          {SEARCH_SORTS.map((sort) => (
            // Relevanz braucht einen Suchbegriff, sonst lehnt der Server die Abfrage ab.
            <option key={sort} value={sort} disabled={sort === "relevance" && !search.q}>
              {t(`assets.sort.${sort}`)}
            </option>
          ))}
        </SelectField>
        <div className="col-span-full flex flex-wrap items-center gap-x-4 gap-y-1">
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={search.openComments === true}
              onChange={(e) => onChange({ openComments: e.target.checked || undefined })}
            />
            {t("assets.filters.openComments")}
          </label>
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={search.archived === true}
              onChange={(e) => onChange({ archived: e.target.checked || undefined })}
            />
            {t("assets.filters.archived")}
          </label>
          {active > 0 && (
            <Button type="button" variant="ghost" size="sm" onClick={() => onChange(NO_FILTERS)}>
              {t("assets.filters.reset")}
            </Button>
          )}
        </div>
      </div>
    </form>
  );
}
