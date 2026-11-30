// Der Kopf der Besetzung über der Liste (ADR 0029, Abschnitt 6): Zustandsschalter, Bestandsstreifen, der Hinweis
// „Noch kein Abgleich“, der Typ als Umschalter und das Suchfeld, das zur Bibliothek springt. Die Liste darunter (Zeilen,
// Raster) steht in `cast-list.tsx`; sie setzt diese Teile zusammen.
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
 * Die Töne eines Schalters (`state-*`, ADR 0029): die Zahl in der Schrift des Zustands, gewählt die Fläche des Zustands
 * mit Rand in seiner Schrift. Ohne Abgleich steht „Nie im Spiel“ als Bestand.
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
 * Die Schalter über der Liste (ADR 0025, Abschnitt 1): je Zustand einer mit Zahl, dazu „Alle“, als Links (der Zustand
 * steht in der Adresse). Nur „Wartet auf dich“ tritt hervor, solange dort etwas ist (getönte Fläche auch ungewählt); eine
 * Null steht gedämpft. Darunter der Bestandsstreifen des Projekts (ADR 0029, Abschnitt 2) aus denselben Zahlen, sobald es etwas zu zeigen gibt.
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
  // „Gebraucht“ (ADR 0028) nur, wenn dort etwas ist oder man gerade dort steht: Die meisten Projekte brauchen es nicht.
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
              {/* Im DOM erst der Name, dann die Zahl (so liest sie der Text); zu sehen ist die Zahl vorn. */}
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
      {/* Ohne Assets (auch bei einem Typ ohne Assets) kein leerer Streifen; der Leertext darunter sagt es. */}
      {inventoryTotal(counts) > 0 && (
        <InventoryStrip
          counts={counts}
          synced={synced}
          // Die Kerbe hat die Farbe der Arbeitsfläche, auf der der Streifen steht.
          className="[--notch:var(--muted)]"
        />
      )}
    </div>
  );
}

/** Wann das Projekt zuletzt mit dem Spiel abgeglichen wurde, ruhig unter dem Streifen. */
export function SyncedNote({ syncedAt }: { syncedAt: string }) {
  const { t, i18n } = useTranslation();
  return (
    <p className="text-muted-foreground type-meta">
      {t("cast.synced", { when: formatRelative(syncedAt, i18n.language) })}
    </p>
  );
}

/**
 * Der Hinweis ohne Abgleich als schmale Zeile: „Einrichten“ klappt auf, wie man ihn einschaltet (`kiste init`,
 * `kiste sync`; was zwischen Backticks steht, ist Code), „Ausblenden“ merkt sich der Browser je Benutzer und Projekt.
 */
export function UnsyncedHint({ project }: { project: string }) {
  const { t } = useTranslation();
  const me = useQuery(meQuery).data;
  const projectId = useQuery(projectQuery(project)).data?.id;
  const [open, setOpen] = useState(false);
  // Was der Benutzer in dieser Sitzung ausblendet, gilt sofort, auch wenn der Speicher fehlt.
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

/** Der Typ als Umschalter (ADR 0029): „Alle“ und die Typen von Kiste, ohne Zahlen (Zahlen je Typ gibt es nicht). */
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
 * Das Suchfeld der Projektseite: ↵ springt in die Bibliothek mit dem Projekt als Filter und dem Suchbegriff
 * (`/bibliothek?project=<slug>&q=…`); ohne Begriff nur mit dem Projektfilter.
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
