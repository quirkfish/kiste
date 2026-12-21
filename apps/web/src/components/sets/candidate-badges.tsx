import type { Candidate } from "@quirkfish/kiste-api";
import { Link } from "@tanstack/react-router";
import { ArrowRightIcon, BookmarkIcon, CheckIcon, PlusIcon, StarIcon, XIcon } from "lucide-react";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { type CandidateState, canKeep, canTake, firstClickOnly } from "@/lib/candidates";
import { cn } from "@/lib/utils";

const BADGE =
  "inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 font-medium text-xs";
/** A badge as a link: 44 px tall on phones (the text stays small, the tap target does not). */
const BADGE_LINK = "underline-offset-3 hover:underline max-lg:min-h-11";

const TONES = {
  favorite: "bg-stage-favorite text-stage-favorite-foreground",
  picked: "bg-signal text-signal-foreground",
  rejected: "bg-status-rejected text-status-rejected-fg",
  kept: "bg-status-approved text-status-approved-fg",
  keeping: "bg-secondary text-muted-foreground",
} as const;

/** `project/asset` as route parameters. */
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
  /** Where the badge leads: `ref` is `project/asset`, `version` the version there. */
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
 * The badges of a candidate (ADR 0020, ADR 0021): **Agent's favorite**, after a human decision **Picked** (after
 * "None fits" **Rejected**), **Kept** with a link to its own asset and, while "+ Keep" is pending, **Keeping …**. The
 * link to the pick's version in the target sits on "Picked" or "Rejected"; before a decision the pick is the favorite,
 * so the link sits on its badge. `target` is the set's target (`project/asset`), `null` if there is none or it is hidden.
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
  // Without a decision (a decision is `picked` or `none`) the pick is the agent's favorite.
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

/** The key inside the button, desktop only; `aria-keyshortcuts` announces it. */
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
 * **Take** and **+ Keep** on a candidate (ADR 0020, ADR 0021): Take makes its version the target's current one; on the
 * pick it only appears when the pick's version is no longer current, and never on an unbuilt pick of a raw set
 * (`canTake`). Keep is not offered on the pick or on a candidate already kept. The buttons sit on the contact sheet
 * tiles; their keys (`n`, `b`) apply to the highlighted tile and are not shown on them.
 */
export function CandidateActions({
  candidate,
  state,
  className,
  onTake,
  onKeep,
}: {
  candidate: Candidate;
  state: CandidateState;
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
          size="sm"
          aria-label={t("sets.action.takeLabel", { number: candidate.number })}
          onClick={firstClickOnly(onTake)}
        >
          <ArrowRightIcon />
          {t("sets.action.take")}
        </Button>
      )}
      {keep && (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          aria-label={t("sets.action.keepLabel", { number: candidate.number })}
          onClick={onKeep}
        >
          <PlusIcon />
          {t("sets.action.keep")}
        </Button>
      )}
    </div>
  );
}
