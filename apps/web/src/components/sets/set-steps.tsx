import type { Asset, Candidate, CandidateSet } from "@kiste/api";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { cn } from "cn";
import { CheckIcon } from "lucide-react";
import { Fragment, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { originQuery } from "@/api";
import { finaleParam, MIN_COMPARED } from "@/lib/finale";
import { groupOrigins, type Origin } from "@/lib/origin";

/** Die drei Schritte eines Laufs (ADR 0012): im Kontaktabzug sichten, im Finale vergleichen, dann entscheiden. */
export type Step = "review" | "finale" | "decide";

/**
 * Eine Marke der Schrittleiste: die Nummer (bei „erledigt“ ein Haken), der Name und was dazu zu sagen ist. Gibt es einen
 * Weg zu diesem Schritt, baut `link` den Link um sie (mit der Gestalt der Marke als `className`).
 */
function StepPill({
  number,
  done,
  current,
  label,
  detail,
  link,
}: {
  number: number;
  done?: boolean;
  current?: boolean;
  label: string;
  detail?: string;
  link?: (props: { className: string; children: ReactNode }) => ReactNode;
}) {
  const className = cn(
    "inline-flex h-9 items-center gap-2 rounded-full border bg-card pr-3.5 pl-1.5 font-semibold text-[13.5px] max-lg:h-11",
    current ? "border-foreground text-foreground" : "text-muted-foreground",
    link && "hover:border-foreground hover:text-foreground",
  );
  const body = (
    <>
      <span
        aria-hidden
        className={cn(
          "grid size-6 shrink-0 place-items-center rounded-full bg-secondary font-semibold text-foreground text-xs",
          current && "bg-primary text-primary-foreground",
          done && !current && "bg-status-approved text-status-approved-fg",
        )}
      >
        {done && !current ? <CheckIcon className="size-3.5" strokeWidth={2.6} /> : number}
      </span>
      {label}
      {detail && <span className="font-normal text-muted-foreground">{detail}</span>}
    </>
  );
  return (
    <li aria-current={current ? "step" : undefined}>
      {link ? link({ className, children: body }) : <span className={className}>{body}</span>}
    </li>
  );
}

/**
 * Die Schritte im Kopf: **Sichten** (wie viele Kandidaten markiert sind), **Finale** (die Favoriten nebeneinander, ein Link
 * ab zwei Favoriten) und **Entscheiden** (erledigt, wenn der Lauf einen Ausgang hat oder etwas übernommen ist). `current`
 * ist der Schritt der Seite. Die anderen Schritte, zu denen es einen Weg gibt, sind Links.
 */
export function SetSteps({
  set,
  current,
  counts,
  favorites,
  decided,
}: {
  set: Asset;
  current: Step;
  counts: CandidateSet["counts"];
  /** Die Favoriten des Sets, nach Nummer: Das Finale öffnet mit den ersten vier. */
  favorites: readonly Candidate[];
  /** Der Lauf ist entschieden: Er hat einen Ausgang, oder ein Kandidat ist übernommen. */
  decided: boolean;
}) {
  const { t } = useTranslation();
  const params = { project: set.projectSlug, set: set.slug };

  return (
    <ol aria-label={t("sets.steps.label")} className="m-0 flex list-none flex-wrap gap-2 p-0">
      <StepPill
        number={1}
        current={current === "review"}
        done={current !== "review" && counts.none === 0 && counts.total > 0}
        label={t("sets.steps.review")}
        detail={t("sets.steps.reviewCount", {
          done: counts.total - counts.none,
          total: counts.total,
        })}
        link={
          current === "review"
            ? undefined
            : ({ className, children }) => (
                <Link
                  to="/p/$project/sets/$set"
                  params={params}
                  search={{ c: undefined, mark: undefined, size: undefined }}
                  className={className}
                >
                  {children}
                </Link>
              )
        }
      />
      <StepPill
        number={2}
        current={current === "finale"}
        label={t("sets.steps.finale")}
        detail={t("sets.steps.finaleCount", { count: favorites.length })}
        link={
          current === "finale" || favorites.length < MIN_COMPARED
            ? undefined
            : ({ className, children }) => (
                <Link
                  to="/p/$project/sets/$set/finale"
                  params={params}
                  search={{ c: finaleParam(favorites) }}
                  className={className}
                >
                  {children}
                </Link>
              )
        }
      />
      <StepPill
        number={3}
        current={current === "decide"}
        done={decided}
        label={t("sets.steps.decide")}
      />
    </ol>
  );
}

/** Der Link auf die Einzelansicht eines Kandidaten (`c`) oder, ohne Nummer, auf den Kontaktabzug des Sets aus `projekt/set`. */
function CandidateLink({
  setRef,
  number,
  label,
  children,
}: {
  setRef: string;
  number?: number;
  label?: string;
  children: ReactNode;
}) {
  const [project = "", slug = ""] = setRef.split("/");
  return (
    <Link
      to="/p/$project/sets/$set"
      params={{ project, set: slug }}
      search={{ c: number, mark: undefined, size: undefined }}
      aria-label={label}
      className="inline-flex underline underline-offset-3 hover:text-foreground max-lg:min-h-11 max-lg:items-center"
    >
      {children}
    </Link>
  );
}

/**
 * Die Herkunftskette als Brotkrumen (ADR 0014): „Lauf 1 → #17 → Lauf 2“, ältester Lauf zuerst, am Ende dieses Set.
 * Die direkten Vorgänger nennt das Set selbst (`direct`, `derivedFrom`), weiter zurück folgt die Kette ihnen mit je einer
 * Anfrage (`originQuery`, begrenzt); bis dahin stehen die direkten da. Ein Set ohne Vorgänger hat keine Kette. Mehrere
 * Sets in einer Stufe stehen mit „+“ nebeneinander. Die Nummern führen in die Einzelansicht des Kandidaten.
 */
export function OriginTrail({ set, direct }: { set: Asset; direct: readonly Origin[] }) {
  const { t } = useTranslation();
  const chain = useQuery({ ...originQuery(set.id, direct), enabled: direct.length > 0 });
  if (direct.length === 0) return null;
  const levels = chain.data ?? [groupOrigins(direct)];
  const arrow = (
    <li aria-hidden className="text-muted-foreground">
      →
    </li>
  );

  return (
    <nav aria-label={t("sets.origin.label")}>
      <ol className="m-0 flex list-none flex-wrap items-center gap-x-2 gap-y-1 p-0 text-[13px] text-muted-foreground">
        {levels.map((level) =>
          level.map((step, index) => (
            <Fragment key={step.assetId}>
              {index > 0 && <li aria-hidden>+</li>}
              <li>
                <CandidateLink setRef={step.ref}>{step.name}</CandidateLink>
              </li>
              {arrow}
              <li className="mono flex gap-1.5">
                {step.numbers.map((number) => (
                  <CandidateLink
                    key={number}
                    setRef={step.ref}
                    number={number}
                    label={t("sets.origin.candidate", { number, name: step.name })}
                  >
                    #{number}
                  </CandidateLink>
                ))}
              </li>
              {index === level.length - 1 && arrow}
            </Fragment>
          )),
        )}
        <li aria-current="page" className="font-semibold text-foreground">
          {set.name}
        </li>
      </ol>
    </nav>
  );
}
