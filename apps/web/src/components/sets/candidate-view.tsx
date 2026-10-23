import type { Asset, Candidate } from "@kiste/api";
import { Link } from "@tanstack/react-router";
import {
  CheckIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  LayoutGridIcon,
  StarIcon,
  XIcon,
} from "lucide-react";
import { useRef } from "react";
import { useTranslation } from "react-i18next";
import { MetadataPanel } from "@/components/asset-detail/metadata-panel";
import { OrientationEditProvider } from "@/components/asset-detail/model-orientation";
import { VersionByline } from "@/components/asset-detail/version-byline";
import { Viewer } from "@/components/asset-detail/viewer";
import { CommentsPanel } from "@/components/comments/comments-panel";
import { PinsProvider } from "@/components/pins/pins-provider";
import { SpriteEditProvider } from "@/components/sprite/sprite-edit";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type { CandidateSearch } from "@/lib/candidates";
import { isPromotable } from "@/lib/candidates";
import { useFocusOnMount } from "@/lib/hooks";
import { seedOf } from "@/lib/version-info";

/** Taste im Namen einer Schaltfläche: nur am Desktop, Screenreader hören `aria-keyshortcuts`. */
function Hint({ children }: { children: string }) {
  return (
    <kbd
      aria-hidden
      className="ml-1 hidden rounded border bg-background/60 px-1 font-mono text-muted-foreground text-xs lg:inline"
    >
      {children}
    </kbd>
  );
}

/**
 * Schaltfläche zum vorigen oder nächsten Kandidaten: ein Link, der den Eintrag der Einzelansicht im Verlauf ersetzt (die
 * Zurück-Taste führt so ins Raster, nicht durch alle gesehenen Kandidaten). Ohne Ziel gesperrt.
 */
function StepButton({
  set,
  search,
  target,
  direction,
  label,
}: {
  set: Asset;
  search: CandidateSearch;
  target?: Candidate;
  direction: "previous" | "next";
  label: string;
}) {
  const Icon = direction === "previous" ? ChevronLeftIcon : ChevronRightIcon;
  if (!target) {
    return (
      <Button variant="outline" size="icon" disabled aria-label={label}>
        <Icon />
      </Button>
    );
  }
  return (
    <Button asChild variant="outline" size="icon">
      <Link
        to="/p/$project/sets/$set"
        params={{ project: set.projectSlug, set: set.slug }}
        search={{ ...search, c: target.number }}
        replace
        aria-label={label}
        aria-keyshortcuts={direction === "previous" ? "ArrowLeft" : "ArrowRight"}
      >
        <Icon />
      </Link>
    </Button>
  );
}

/**
 * Einzelansicht eines Kandidaten (F-21, F-23): das Bild groß (der Viewer der Detailseite), Seed, Herkunft und Prompt,
 * darunter die Kommentare zu diesem Kandidaten. Darüber stehen die Schaltflächen für Favorit und Verwerfen (auf dem Handy
 * groß und über die ganze Breite), das Kästchen zum Auswählen, der Weg zurück ins Raster und zum vorigen und nächsten
 * Kandidaten. `previous` und `next` sind die Nachbarn im gefilterten Raster; fehlt einer, ist die Schaltfläche gesperrt.
 * Wer dem Kandidaten vorher übernommen wurde, bekommt den Link zum Ziel. Kommt die Ansicht aus dem Raster (`focusHeading`),
 * nimmt ihre Überschrift den Fokus: Die Kachel, auf der er lag, ist verschwunden, und der Screenreader liest, wo er ist.
 */
export function CandidateView({
  set,
  candidate,
  candidates,
  previous,
  next,
  search,
  selected,
  focusHeading = false,
  onMark,
  onToggleSelect,
  onBack,
}: {
  set: Asset;
  candidate: Candidate;
  /** Alle Kandidaten des Sets (für die Versionen im Kommentarbereich und die Gesamtzahl). */
  candidates: readonly Candidate[];
  previous?: Candidate;
  next?: Candidate;
  /** Adresse der Ansicht ohne die Einzelansicht. */
  search: CandidateSearch;
  selected: boolean;
  /** Der Fokus geht beim Erscheinen auf die Überschrift (nur der Wert beim ersten Rendern zählt). */
  focusHeading?: boolean;
  /** Favorit und Verwerfen; ohne fehlen die Knöpfe (nur mit `write` im Projekt). */
  onMark?: (mark: "favorite" | "rejected") => void;
  /** Das Kästchen zum Auswählen; ohne fehlt es (nur mit `write` im Projekt). */
  onToggleSelect?: () => void;
  /** Zurück ins Raster (Esc). */
  onBack: () => void;
}) {
  const { t } = useTranslation();
  const heading = useRef<HTMLHeadingElement>(null);
  useFocusOnMount(focusHeading, heading);
  const seed = seedOf(candidate);
  const [promotedProject = set.projectSlug, promotedAsset = ""] =
    candidate.promoted?.ref.split("/") ?? [];

  return (
    <div data-slot="candidate-view" className="grid gap-4">
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" variant="outline" aria-keyshortcuts="Escape" onClick={onBack}>
          <LayoutGridIcon />
          {/* Auf dem Handy nur das Symbol: Der Platz gehört dem Titel und den Pfeilen. */}
          <span className="max-md:sr-only">{t("sets.single.back")}</span>
          <Hint>Esc</Hint>
        </Button>
        {/* `tabIndex={-1}`: fokussierbar per Programm, nicht in der Tab-Reihenfolge; ohne Rahmen, es ist keine Bedienfläche. */}
        <h2 ref={heading} tabIndex={-1} className="font-medium outline-none">
          {t("sets.single.title", { number: candidate.number, total: candidates.length })}
        </h2>
        <div className="ml-auto flex gap-1">
          <StepButton
            set={set}
            search={search}
            target={previous}
            direction="previous"
            label={t("sets.single.previous")}
          />
          <StepButton
            set={set}
            search={search}
            target={next}
            direction="next"
            label={t("sets.single.next")}
          />
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2 empty:hidden">
        {onMark && (
          <>
            <Button
              type="button"
              variant={candidate.mark === "favorite" ? "default" : "outline"}
              aria-pressed={candidate.mark === "favorite"}
              aria-keyshortcuts="f"
              className="max-md:min-w-0 max-md:flex-1"
              onClick={() => onMark("favorite")}
            >
              <StarIcon className={candidate.mark === "favorite" ? "fill-current" : undefined} />
              {t("sets.action.favorite")}
              <Hint>f</Hint>
            </Button>
            <Button
              type="button"
              variant={candidate.mark === "rejected" ? "destructive" : "outline"}
              aria-pressed={candidate.mark === "rejected"}
              aria-keyshortcuts="x"
              className="max-md:min-w-0 max-md:flex-1"
              onClick={() => onMark("rejected")}
            >
              <XIcon />
              {t("sets.action.reject")}
              <Hint>x</Hint>
            </Button>
          </>
        )}
        {candidate.promoted ? (
          <Badge className="gap-1 bg-green-100 px-2 py-1 text-green-900 text-sm dark:bg-green-500/20 dark:text-green-200">
            <CheckIcon className="size-3.5" aria-hidden />
            {t("sets.promotedTo")}
            <Link
              to="/p/$project/a/$asset"
              params={{ project: promotedProject, asset: promotedAsset }}
              className="font-medium underline"
            >
              {candidate.promoted.ref}
            </Link>
          </Badge>
        ) : (
          onToggleSelect && (
            <label className="flex min-h-10 items-center gap-2 text-sm max-lg:min-h-11 max-md:w-full md:min-h-8">
              <input
                type="checkbox"
                className="size-5 accent-primary"
                checked={selected}
                disabled={!isPromotable(candidate)}
                onChange={onToggleSelect}
              />
              {t("sets.single.select")}
            </label>
          )
        )}
      </div>
      <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1 text-sm">
        {seed && (
          <p>
            <span className="text-muted-foreground">{t("assetDetail.metadata.fact.seed")} </span>
            <span className="font-medium font-mono">{seed}</span>
          </p>
        )}
        <VersionByline version={candidate} />
      </div>
      <PinsProvider asset={set} shown={candidate}>
        <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_22rem]">
          <div className="min-w-0">
            <SpriteEditProvider asset={set} shown={candidate} candidates={candidates}>
              <OrientationEditProvider asset={set} shown={candidate}>
                <Viewer asset={set} version={candidate} />
              </OrientationEditProvider>
            </SpriteEditProvider>
          </div>
          <div className="grid min-w-0 gap-4">
            <MetadataPanel version={candidate} />
            {/* Mit `key`: Ein angefangener Kommentar gehört zu diesem Kandidaten, nicht zum nächsten, zu dem man blättert. */}
            <CommentsPanel key={candidate.id} asset={set} versions={candidates} shown={candidate} />
          </div>
        </div>
      </PinsProvider>
    </div>
  );
}
