import type { Asset } from "@kiste/api";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Fragment, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { originQuery } from "@/api";
import { groupOrigins, type Origin } from "@/lib/origin";

/** Der Link auf die Einzelansicht eines Kandidaten (`c`) oder, ohne Nummer, auf die Seite des Sets aus `projekt/set`. */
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
      search={{ c: number, size: undefined }}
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
