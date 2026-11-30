import type { Candidate } from "@kiste/api";
import { Link } from "@tanstack/react-router";
import { ArrowRightIcon, BookmarkIcon, CheckIcon, PlusIcon, StarIcon, XIcon } from "lucide-react";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { type CandidateState, canKeep, canTake, firstClickOnly } from "@/lib/candidates";
import { cn } from "@/lib/utils";

const BADGE =
  "inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 font-medium text-xs";
/** Eine Marke als Link: am Handy 44 px hoch (die Schrift bleibt klein, die Tippfläche nicht). */
const BADGE_LINK = "underline-offset-3 hover:underline max-lg:min-h-11";

const TONES = {
  favorite: "bg-amber-100 text-amber-900 dark:bg-amber-500/20 dark:text-amber-200",
  picked: "bg-signal text-signal-foreground",
  rejected: "bg-status-rejected text-status-rejected-fg",
  kept: "bg-status-approved text-status-approved-fg",
  keeping: "bg-secondary text-muted-foreground",
} as const;

/** `projekt/asset` als Parameter der Route. */
function assetParams(ref: string) {
  const [project = "", asset = ""] = ref.split("/");
  return { project, asset };
}

function Mark({
  tone,
  icon,
  children,
  link,
}: {
  tone: keyof typeof TONES;
  icon: ReactNode;
  children: ReactNode;
  /** Wohin die Marke führt: `ref` ist `projekt/asset`, `version` die Version dort. */
  link?: { ref: string; version?: number; label: string };
}) {
  const className = cn(BADGE, TONES[tone]);
  if (!link) {
    return (
      <span className={className}>
        {icon}
        {children}
      </span>
    );
  }
  return (
    <Link
      to="/p/$project/a/$asset"
      params={assetParams(link.ref)}
      search={{ v: link.version }}
      aria-label={link.label}
      className={cn(className, BADGE_LINK)}
    >
      {icon}
      {children}
    </Link>
  );
}

/**
 * Die Marken eines Kandidaten (ADR 0020, ADR 0021): **Favorit des Agenten**, nach einer Entscheidung eines Menschen
 * **Gewählt** (nach „Keiner passt“ **Verworfen**), **Behalten** mit Link auf das eigene Asset und, solange „+ Behalten“
 * wartet, **Wird behalten …**. Der Link auf die Version der Wahl im Ziel sitzt an „Gewählt“ bzw. „Verworfen“; vor einer
 * Entscheidung ist die Wahl der Favorit, dann sitzt er an dessen Marke. `target` ist das Ziel des Sets
 * (`projekt/asset`), `null`, wenn es keins gibt oder es verborgen ist.
 */
export function CandidateBadges({
  candidate,
  state,
  target,
  className,
}: {
  candidate: Candidate;
  state: CandidateState;
  target: string | null;
  className?: string;
}) {
  const { t } = useTranslation();
  const version = candidate.targetVersion?.version;
  const pickLink = (key: "sets.badge.pickedLink" | "sets.badge.favoriteLink") =>
    target && version !== undefined
      ? { ref: target, version, label: t(key, { ref: target, version }) }
      : undefined;
  // Ohne Entscheidung (eine Entscheidung ist `picked` oder `none`) ist die Wahl der Favorit des Agenten.
  const undecidedPick = state.isPick && !state.picked && !state.rejected;
  if (!state.favorite && !state.picked && !state.rejected && !state.kept && !state.keeping) {
    return null;
  }
  return (
    <div className={cn("flex flex-wrap items-center gap-1", className)}>
      {state.favorite && (
        <Mark
          tone="favorite"
          icon={<StarIcon className="size-3 fill-current" aria-hidden />}
          link={undecidedPick ? pickLink("sets.badge.favoriteLink") : undefined}
        >
          {t("sets.badge.favorite")}
        </Mark>
      )}
      {state.picked && (
        <Mark
          tone="picked"
          icon={<CheckIcon className="size-3" aria-hidden />}
          link={pickLink("sets.badge.pickedLink")}
        >
          {t("sets.badge.picked")}
        </Mark>
      )}
      {state.rejected && (
        <Mark
          tone="rejected"
          icon={<XIcon className="size-3" aria-hidden />}
          link={pickLink("sets.badge.pickedLink")}
        >
          {t("sets.badge.rejected")}
        </Mark>
      )}
      {candidate.promoted && (
        <Mark
          tone="kept"
          icon={<BookmarkIcon className="size-3" aria-hidden />}
          link={{
            ref: candidate.promoted.ref,
            label: t("sets.badge.keptLink", { ref: candidate.promoted.ref }),
          }}
        >
          {t("sets.badge.kept")}
        </Mark>
      )}
      {state.keeping && (
        <Mark tone="keeping" icon={<BookmarkIcon className="size-3" aria-hidden />}>
          {t("sets.badge.keeping")}
        </Mark>
      )}
    </div>
  );
}

/** Die Taste im Knopf, nur am Rechner; `aria-keyshortcuts` sagt sie an. */
export function Kbd({ children, inverse }: { children: ReactNode; inverse?: boolean }) {
  return (
    <kbd
      aria-hidden
      className={cn(
        "ml-1 hidden rounded border px-1 font-mono text-xs lg:inline",
        inverse ? "border-primary-foreground/40" : "bg-background/60 text-muted-foreground",
      )}
    >
      {children}
    </kbd>
  );
}

/**
 * **Nehmen** und **+ Behalten** an einem Kandidaten (ADR 0020, ADR 0021): Nehmen macht seine Version zur aktuellen des
 * Ziels; an der Wahl steht es nur, wenn ihre Version nicht mehr die aktuelle ist, an einer nicht gebauten Wahl eines
 * Rohmaterial-Sets nie (`canTake`). Behalten nicht an der Wahl und nicht an einem schon behaltenen. `keys`: Die Knöpfe
 * nennen ihre Tasten (`n`, `b`), wie in der Einzelansicht, wo sie dem gezeigten Kandidaten gelten; im Raster gelten die
 * Tasten der hervorgehobenen Kachel, die Knöpfe nennen sie dort nicht.
 */
export function CandidateActions({
  candidate,
  state,
  keys = false,
  className,
  onTake,
  onKeep,
}: {
  candidate: Candidate;
  state: CandidateState;
  keys?: boolean;
  className?: string;
  onTake: () => void;
  onKeep: () => void;
}) {
  const { t } = useTranslation();
  const take = canTake(state);
  const keep = canKeep(state);
  if (!take && !keep) return null;
  return (
    <div className={cn("flex flex-wrap gap-1", className)}>
      {take && (
        <Button
          type="button"
          variant="outline"
          size={keys ? "default" : "sm"}
          aria-label={t("sets.action.takeLabel", { number: candidate.number })}
          aria-keyshortcuts={keys ? "n" : undefined}
          onClick={firstClickOnly(onTake)}
        >
          <ArrowRightIcon />
          {t("sets.action.take")}
          {keys && <Kbd>n</Kbd>}
        </Button>
      )}
      {keep && (
        <Button
          type="button"
          variant="ghost"
          size={keys ? "default" : "sm"}
          aria-label={t("sets.action.keepLabel", { number: candidate.number })}
          aria-keyshortcuts={keys ? "b" : undefined}
          onClick={onKeep}
        >
          <PlusIcon />
          {t("sets.action.keep")}
          {keys && <Kbd>b</Kbd>}
        </Button>
      )}
    </div>
  );
}
