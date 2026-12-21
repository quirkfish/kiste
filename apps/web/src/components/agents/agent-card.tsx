import { type Agent, unwrap } from "@quirkfish/kiste-api";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ChevronDownIcon, PencilIcon, PlusIcon } from "lucide-react";
import { useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { AGENTS_KEY, client } from "@/api";
import { AgentDialog } from "@/components/agents/agent-dialog";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { TokenDialog } from "@/components/tokens/token-dialog";
import { TokenList } from "@/components/tokens/token-list";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { formatDate, formatRelative } from "@/lib/format";
import { NEVER_PAUSE } from "@/lib/mutation-mode";

/**
 * An agent with rename, deactivate or activate (each after confirmation) and its expandable tokens. A deactivated agent
 * gets no new tokens; its old ones are not valid until it is active again.
 */
export function AgentCard({ agent }: { agent: Agent }) {
  const { t, i18n } = useTranslation();
  const queryClient = useQueryClient();
  const [tokensOpen, setTokensOpen] = useState(false);
  const [confirming, setConfirming] = useState(false);
  // Fix the dialog's question when it opens: after toggling, the agent shows the other state, and the dialog must not
  // ask the opposite question while it fades out.
  const [action, setAction] = useState<"enable" | "disable">("disable");
  const panelId = useId();
  const toggleButton = useRef<HTMLButtonElement>(null);
  const disabled = agent.disabledAt !== null;

  const toggle = useMutation({
    ...NEVER_PAUSE,
    mutationFn: async () =>
      unwrap(
        await client.api.POST(
          action === "enable" ? "/agents/{id}/enable" : "/agents/{id}/disable",
          {
            params: { path: { id: agent.id } },
          },
        ),
      ),
    onSuccess: async () => {
      // The tokens stay as they are (they are just not valid while the agent is deactivated); only the list reloads.
      await queryClient.invalidateQueries({ queryKey: AGENTS_KEY });
      setConfirming(false);
    },
  });

  return (
    <li className="grid min-w-0 gap-3 rounded-xl border bg-card p-4 text-card-foreground">
      <div className="flex flex-wrap items-start gap-x-3 gap-y-2">
        <div className="min-w-0 flex-1">
          <h2 className="break-words font-medium">{agent.name}</h2>
          <p className="break-all font-mono text-muted-foreground text-xs">@{agent.handle}</p>
          <p className="text-muted-foreground text-xs">
            {t("agents.created", { date: formatDate(agent.createdAt, i18n.resolvedLanguage) })}
          </p>
          {/* When it last used a token (F-73); was in the sidebar until ADR 0029. */}
          <p className="text-muted-foreground text-xs">
            {agent.lastActiveAt
              ? t("users.lastActive", {
                  when: formatRelative(agent.lastActiveAt, i18n.resolvedLanguage),
                })
              : t("users.neverActive")}
          </p>
        </div>
        {disabled && <Badge>{t("agents.disabled")}</Badge>}
      </div>
      <div className="flex flex-wrap gap-1">
        <AgentDialog agent={agent}>
          <Button
            variant="ghost"
            size="sm"
            aria-label={t("agents.renameLabel", { name: agent.name })}
          >
            <PencilIcon />
            {t("agents.rename")}
          </Button>
        </AgentDialog>
        <Button
          ref={toggleButton}
          variant="ghost"
          size="sm"
          aria-label={t(disabled ? "agents.enableLabel" : "agents.disableLabel", {
            name: agent.name,
          })}
          onClick={() => {
            toggle.reset();
            setAction(disabled ? "enable" : "disable");
            setConfirming(true);
          }}
        >
          {t(disabled ? "agents.enable" : "agents.disable")}
        </Button>
        <Button
          variant="ghost"
          size="sm"
          aria-expanded={tokensOpen}
          // The panel only exists while open; a reference to a missing element would be invalid.
          aria-controls={tokensOpen ? panelId : undefined}
          aria-label={t("agents.tokensOf", { name: agent.name })}
          onClick={() => setTokensOpen(!tokensOpen)}
        >
          <ChevronDownIcon className={tokensOpen ? "rotate-180" : undefined} />
          {t("agents.tokens")}
        </Button>
      </div>
      {tokensOpen && (
        <div id={panelId} className="grid gap-3 border-t pt-3">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <h3 className="font-medium text-sm">{t("agents.tokensOf", { name: agent.name })}</h3>
            {!disabled && (
              <TokenDialog agent={agent}>
                <Button size="sm" className="ml-auto">
                  <PlusIcon />
                  {t("tokens.new")}
                </Button>
              </TokenDialog>
            )}
          </div>
          {disabled && <p className="text-muted-foreground text-sm">{t("agents.disabledHint")}</p>}
          <TokenList agentId={agent.id} label={t("agents.tokensOf", { name: agent.name })} />
        </div>
      )}
      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        title={t(`agents.${action}Dialog.title`, { name: agent.name })}
        description={t(`agents.${action}Dialog.description`)}
        confirmLabel={t(`agents.${action}Dialog.confirm`)}
        destructive={action === "disable"}
        pending={toggle.isPending}
        error={toggle.error}
        errorScope="agents"
        onConfirm={() => toggle.mutate()}
        onCloseAutoFocus={(event) => {
          // Back to the button, even if the browser did not focus it on click (Safari).
          event.preventDefault();
          toggleButton.current?.focus();
        }}
      />
    </li>
  );
}
