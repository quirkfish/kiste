// The cast header above the list (ADR 0029, section 6): state switches, inventory strip, the "No game sync yet" hint,
// the type toggle and the search field that jumps to the library. The list below (rows, grid) is in `cast-list.tsx`,
// which puts these parts together.
import { ASSET_TYPES, type AssetType, type CastState } from "@kiste/core";
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { Gamepad2Icon, SearchIcon } from "lucide-react";
import { type FormEvent, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { meQuery, projectQuery } from "@/api";
import { stateLabelKey } from "@/components/cast/cast-row";
import { CodeText } from "@/components/code-text";
import { InventoryStrip } from "@/components/start/inventory-strip";
import { Input } from "@/components/ui/input";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { type CastCounts, type CastSearch, type CastView, shownStates } from "@/lib/cast";
import { formatRelative } from "@/lib/format";
import { inventoryTotal } from "@/lib/inventory";
import { LIBRARY } from "@/lib/nav";
import { hideUnsyncedHint, isUnsyncedHintHidden } from "@/lib/unsynced-hint";
import { cn } from "@/lib/utils";

/**
 * The tones of a switch (`state-*`, ADR 0029): the number in the state's text color, when selected the state's surface
 * with a border in its text color. Without a game sync "Never in game" shows as inventory.
 */
const TONES: Record<CastState | "stock" | "all", { number: string; on: string }> = {
  waiting: { number: "text-state-attn-fg", on: "bg-state-attn ring-state-attn-fg" },
  new: { number: "text-state-new-fg", on: "bg-state-new ring-state-new-fg" },
  in_game: { number: "text-state-game-fg", on: "bg-state-game ring-state-game-fg" },
  needed: { number: "text-state-need-fg", on: "bg-state-need ring-state-need-fg" },
  left_game: { number: "text-state-left-fg", on: "bg-state-left ring-state-left-fg" },
  never: { number: "text-state-never-fg", on: "bg-state-never ring-state-never-fg" },
  stock: { number: "text-state-stock-fg", on: "bg-state-stock ring-state-stock-fg" },
  all: { number: "text-foreground", on: "bg-secondary ring-foreground" },
};

/**
 * The switches above the list (ADR 0025, section 1): one per state with a count, plus "All", as links (the state is in
 * the URL). Only "Waiting for you" stands out while it has something (tinted surface even when not selected); a zero is
 * muted. Below, the project's inventory strip (ADR 0029, section 2) from the same numbers, once there is something to show.
 */
export function CastSwitches({
  project,
  search,
  active,
  counts,
  synced,
}: {
  project: string;
  search: CastSearch;
  active: CastView;
  counts: CastCounts;
  synced: boolean;
}) {
  const { t } = useTranslation();
  // "Needed" (ADR 0028) only when it has something or is currently selected: most projects don't need it.
  const states = shownStates(synced).filter(
    (state) => state !== "needed" || counts.needed > 0 || active === "needed",
  );
  const total = states.reduce((sum, state) => sum + counts[state], 0);
  const views: { view: CastView; label: string; count: number }[] = [
    ...states.map((state) => ({
      view: state,
      label: t(stateLabelKey(state, synced)),
      count: counts[state],
    })),
    { view: "all", label: t("cast.state.all"), count: total },
  ];
  return (
    <div className="grid gap-3">
      <nav aria-label={t("cast.states")} className="flex flex-wrap gap-2">
        {views.map(({ view, label, count }) => {
          const hot = view === "waiting" && count > 0;
          const tone = TONES[view === "never" && !synced ? "stock" : view];
          const on = view === active;
          return (
            <Link
              key={view}
              to="/p/$project"
              params={{ project }}
              search={{ ...search, state: view, open: undefined }}
              aria-current={on ? "page" : undefined}
              aria-label={t("cast.switch", { label, count })}
              data-hot={hot ? "" : undefined}
              className={cn(
                "inline-flex min-h-11 flex-row-reverse items-baseline justify-end gap-2 rounded-[16px] px-4 py-2 shadow-edge outline-none transition-colors duration-80 focus-visible:ring-3 focus-visible:ring-ring",
                on
                  ? cn("text-foreground ring-2", tone.on)
                  : cn(
                      "text-muted-foreground ring-1 ring-border hover:bg-accent",
                      hot ? "bg-state-attn" : "bg-card",
                    ),
              )}
            >
              {/* In the DOM first the name, then the number (that is how text reads it); visually the number comes first. */}
              <span className="font-semibold text-[13px]">{label}</span>
              <span
                className={cn(
                  "font-bold font-heading text-[22px] tabular-nums leading-none [font-stretch:90%]",
                  count > 0 ? tone.number : "text-muted-foreground",
                )}
              >
                {count}
              </span>
            </Link>
          );
        })}
      </nav>
      {/* No assets (also for a type without assets): no empty strip; the empty text below says so. */}
      {inventoryTotal(counts) > 0 && (
        <InventoryStrip
          counts={counts}
          synced={synced}
          // The notch has the color of the work surface the strip sits on.
          className="[--notch:var(--muted)]"
        />
      )}
    </div>
  );
}

/** When the project was last synced with the game, quietly below the strip. */
export function SyncedNote({ syncedAt }: { syncedAt: string }) {
  const { t, i18n } = useTranslation();
  return (
    <p className="text-muted-foreground type-meta">
      {t("cast.synced", { when: formatRelative(syncedAt, i18n.language) })}
    </p>
  );
}

/**
 * The no-sync hint as a slim line: "Set up" expands how to enable it (`kiste init`, `kiste sync`; text between
 * backticks is code), "Hide" is remembered by the browser per user and project.
 */
export function UnsyncedHint({ project }: { project: string }) {
  const { t } = useTranslation();
  const me = useQuery(meQuery).data;
  const projectId = useQuery(projectQuery(project)).data?.id;
  const [open, setOpen] = useState(false);
  // What the user hides in this session applies at once, even without storage.
  const [hiddenNow, setHiddenNow] = useState(false);
  const details = useId();
  if (!me || !projectId) return null;
  if (hiddenNow || isUnsyncedHintHidden(me.id, projectId)) return null;
  const link =
    "inline-flex items-center justify-center rounded-sm font-semibold text-foreground underline underline-offset-4 outline-none hover:decoration-2 focus-visible:ring-3 focus-visible:ring-ring max-lg:min-h-11 max-lg:min-w-11";
  return (
    <div
      role="note"
      aria-label={t("cast.unsynced.title")}
      className="grid gap-2 rounded-[16px] border border-dashed px-3.5 py-2 text-sm"
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <Gamepad2Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
        <span className="min-w-0 flex-1">
          {t("cast.unsynced.title")}.{" "}
          <button
            type="button"
            aria-expanded={open}
            aria-controls={details}
            onClick={() => setOpen(!open)}
            className={link}
          >
            {t("cast.unsynced.setup")}
          </button>
        </span>
        <button
          type="button"
          onClick={() => {
            hideUnsyncedHint(me.id, projectId);
            setHiddenNow(true);
          }}
          className={link}
        >
          {t("cast.unsynced.hide")}
        </button>
      </div>
      <p id={details} hidden={!open} className="text-muted-foreground">
        <CodeText text={t("cast.unsynced.hint")} />
      </p>
    </div>
  );
}

type TypeChoice = AssetType | "all";

/** The type as a toggle (ADR 0029): "All" and Kiste's types, without counts (there are no per-type counts). */
export function TypeSwitch({
  value,
  onChange,
}: {
  value: AssetType | undefined;
  onChange: (type: AssetType | undefined) => void;
}) {
  const { t } = useTranslation();
  const options = [
    { value: "all" as const, label: t("cast.anyType") },
    ...ASSET_TYPES.map((type) => ({ value: type, label: t(`assets.type.${type}`) })),
  ];
  return (
    <SegmentedControl<TypeChoice>
      label={t("cast.type")}
      options={options}
      value={value ?? "all"}
      onChange={(choice) => onChange(choice === "all" ? undefined : choice)}
    />
  );
}

/**
 * The project page's search field: ↵ jumps to the library with the project as filter and the search term
 * (`/bibliothek?project=<slug>&q=…`); without a term only with the project filter.
 */
export function ProjectSearch({ project, name }: { project: string; name: string }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [query, setQuery] = useState("");
  function search(event: FormEvent) {
    event.preventDefault();
    const q = query.trim();
    void navigate({ to: LIBRARY, search: q ? { project, q } : { project } });
  }
  return (
    <form onSubmit={search} className="relative w-full lg:w-80">
      <SearchIcon
        aria-hidden
        className="pointer-events-none absolute top-1/2 left-3.5 size-4 -translate-y-1/2 text-muted-foreground"
      />
      <Input
        type="search"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        aria-label={t("cast.search.label", { name })}
        placeholder={t("cast.search.placeholder", { name })}
        className="h-10 pl-10"
      />
    </form>
  );
}
