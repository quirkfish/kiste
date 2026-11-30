import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { agentNavQuery } from "@/api";
import { Actor } from "@/components/actor";
import { NAV_ITEM, NavSection, useNavScope } from "@/components/nav-parts";
import { ErrorState } from "@/components/states";
import { Skeleton } from "@/components/ui/skeleton";
import { isRecentlyActive } from "@/lib/agents";
import { hardError } from "@/lib/errors";
import { formatRelative } from "@/lib/format";
import { LIBRARY } from "@/lib/nav";
import { cn } from "@/lib/utils";

/**
 * Seitenleiste: die Agenten, sichtbar als abgerundetes Quadrat mit Roboter-Symbol (Menschen sind Kreise, die Form
 * trägt die Unterscheidung), mit „aktiv vor …“ aus der letzten Nutzung eines Tokens (`lastActiveAt`, F-73) und einem
 * Punkt, solange das nur Minuten her ist. Ein Klick zeigt in der Bibliothek, was der Agent angelegt hat. Ohne Agenten
 * gibt es den Abschnitt nicht.
 *
 * `lastActiveAt` teilt der Server nur globalen Admins mit (ADR 0016). Fehlt das Feld, heißt das „nicht mitgeteilt“:
 * keine Aktivitätszeile, neutraler Punkt, nur der Name. `null` heißt „noch nie aktiv“.
 */
export function AgentNav({ onNavigate }: { onNavigate: () => void }) {
  const { t, i18n } = useTranslation();
  const agents = useQuery(agentNavQuery);
  const scope = useNavScope();
  if (agents.data?.length === 0) return null;

  return (
    <NavSection label={t("nav.agents")}>
      {agents.isPending && (
        <div role="status" aria-label={t("common.loading")} className="grid gap-1">
          <Skeleton className="h-9" />
          <Skeleton className="h-9" />
        </div>
      )}
      {hardError(agents) && <ErrorState error={agents.error} onRetry={() => agents.refetch()} />}
      <ul className="grid gap-0.5">
        {agents.data?.map((agent) => {
          const known = agent.lastActiveAt !== undefined;
          const active = isRecentlyActive(agent.lastActiveAt);
          return (
            <li key={agent.id}>
              <Link
                to={LIBRARY}
                search={{ creator: agent.handle }}
                activeOptions={{ exact: true }}
                aria-current={scope?.creator === agent.handle ? "page" : undefined}
                onClick={onNavigate}
                // Zwei Zeilen: Name und Aktivität (sofern mitgeteilt).
                className={cn(NAV_ITEM, known && "py-1 lg:min-h-11")}
              >
                <Actor user={agent} size="md" decorative />
                <span className="flex min-w-0 flex-col leading-tight">
                  <span className="truncate">{agent.name}</span>
                  {known && (
                    <>
                      {" "}
                      <span className="truncate font-normal text-muted-foreground text-xs">
                        {agent.lastActiveAt
                          ? t("nav.agentActive", {
                              when: formatRelative(agent.lastActiveAt, i18n.resolvedLanguage),
                            })
                          : t("nav.agentNeverActive")}
                      </span>
                    </>
                  )}
                </span>
                <span
                  aria-hidden
                  data-active={active}
                  className={cn(
                    "ml-auto size-2 shrink-0 rounded-full",
                    active ? "bg-status-approved-fg" : "bg-muted-foreground/50",
                  )}
                />
              </Link>
            </li>
          );
        })}
      </ul>
    </NavSection>
  );
}
