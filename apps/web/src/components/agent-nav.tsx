import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { BotIcon } from "lucide-react";
import { useTranslation } from "react-i18next";
import { agentNavQuery } from "@/api";
import { NAV_ITEM, NavSection, useNavScope } from "@/components/nav-parts";
import { ErrorState } from "@/components/states";
import { Skeleton } from "@/components/ui/skeleton";
import { hardError } from "@/lib/errors";
import { LIBRARY } from "@/lib/nav";

/**
 * Seitenleiste: die Agenten, sichtbar als abgerundetes Quadrat mit Roboter-Symbol (Menschen sind Kreise, die Form
 * trägt die Unterscheidung). Ein Klick zeigt in der Bibliothek, was der Agent angelegt hat. Ohne Agenten gibt es den
 * Abschnitt nicht. Der Aktivitätspunkt („aktiv vor …“) kommt mit M4.5-02.
 */
export function AgentNav({ onNavigate }: { onNavigate: () => void }) {
  const { t } = useTranslation();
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
        {agents.data?.map((agent) => (
          <li key={agent.id}>
            <Link
              to={LIBRARY}
              search={{ creator: agent.handle }}
              activeOptions={{ exact: true }}
              aria-current={scope?.creator === agent.handle ? "page" : undefined}
              onClick={onNavigate}
              className={NAV_ITEM}
            >
              <span
                aria-hidden
                className="grid size-6 shrink-0 place-items-center rounded-md bg-primary text-primary-foreground"
              >
                <BotIcon className="size-3.5" />
              </span>
              <span className="truncate">{agent.name}</span>
            </Link>
          </li>
        ))}
      </ul>
    </NavSection>
  );
}
