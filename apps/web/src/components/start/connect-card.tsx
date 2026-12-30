import { useQuery } from "@tanstack/react-query";
import { PlugIcon } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { agentsQuery, meQuery } from "@/api";
import { ConnectDialog } from "@/components/agents/connect-dialog";
import { Button } from "@/components/ui/button";

const hiddenKey = (userId: string) => `kiste.user.${userId}.connect-hidden`;

/** Storage may be missing (private window); then the card simply comes back with the next visit. */
function readHidden(userId: string) {
  try {
    return localStorage.getItem(hiddenKey(userId)) !== null;
  } catch {
    return false;
  }
}

/**
 * The first step after the setup (ADR 0038): connect an agent. Only for admins, and only as long as there is no agent at
 * all. If an agent has set Kiste up, it has connected itself and this never appears. "Not now" hides it in this browser.
 */
export function ConnectCard() {
  const me = useQuery(meQuery).data;
  return me?.isAdmin ? <Card key={me.id} userId={me.id} /> : null;
}

function Card({ userId }: { userId: string }) {
  const { t } = useTranslation();
  const agents = useQuery(agentsQuery);
  const [hidden, setHidden] = useState(() => readHidden(userId));
  // The dialog creates the agent and then still shows its token: the card with the dialog has to stay until it closes.
  const [connecting, setConnecting] = useState(false);
  if (!connecting && (hidden || agents.data?.length !== 0)) return null;

  return (
    <section
      aria-labelledby="start-connect"
      className="grid gap-3 rounded-tile bg-card p-5 text-card-foreground shadow-edge"
    >
      <h2 id="start-connect" className="font-bold font-heading text-lg">
        {t("start.connect.title")}
      </h2>
      <p className="max-w-prose text-muted-foreground text-sm">{t("start.connect.text")}</p>
      <div className="flex flex-wrap gap-2">
        <ConnectDialog onOpenChange={setConnecting}>
          <Button>
            <PlugIcon />
            {t("connect.open")}
          </Button>
        </ConnectDialog>
        <Button
          variant="ghost"
          onClick={() => {
            try {
              localStorage.setItem(hiddenKey(userId), "1");
            } catch {
              // Without storage it is hidden until the next visit.
            }
            setHidden(true);
          }}
        >
          {t("start.connect.hide")}
        </Button>
      </div>
    </section>
  );
}
