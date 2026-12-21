import { TOKEN_PREFIX } from "@kiste/core";
import { type ApiToken, type Project, unwrap } from "@quirkfish/kiste-api";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { agentTokensQuery, client, projectsQuery, TOKENS_KEY, tokensQuery } from "@/api";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { EmptyState, ErrorState, LoadingState } from "@/components/states";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { hardError } from "@/lib/errors";
import { formatDate, formatDateTime, formatRelative } from "@/lib/format";
import { NEVER_PAUSE } from "@/lib/mutation-mode";
import { projectNames, tokenState } from "@/lib/tokens";
import { cn } from "@/lib/utils";

/** Label above a value; narrow columns wrap long values instead of widening the page. */
function Detail({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-muted-foreground text-xs">{label}</dt>
      <dd className="break-words">{children}</dd>
    </div>
  );
}

/** A token: name, prefix, scopes, projects, expiry, last use; an active one can be revoked after confirmation. */
function TokenItem({
  token,
  agentId,
  projects,
}: {
  token: ApiToken;
  /** The agent that owns the token; without it, the token is the person's own. */
  agentId?: string;
  projects: Project[] | undefined;
}) {
  const { t, i18n } = useTranslation();
  const queryClient = useQueryClient();
  const [confirming, setConfirming] = useState(false);
  const item = useRef<HTMLLIElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const locale = i18n.resolvedLanguage;
  const state = tokenState(token);

  const revoke = useMutation({
    ...NEVER_PAUSE,
    mutationFn: async () =>
      unwrap(
        agentId
          ? await client.api.POST("/agents/{id}/tokens/{tokenId}/revoke", {
              params: { path: { id: agentId, tokenId: token.id } },
            })
          : await client.api.POST("/tokens/{id}/revoke", {
              params: { path: { id: token.id } },
            }),
      ),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: TOKENS_KEY });
      setConfirming(false);
    },
  });

  const names = projectNames(token.projectIds, projects);

  return (
    <li
      ref={item}
      // After revoking, the button is gone; focus moves to the token, which now shows as revoked.
      tabIndex={-1}
      className="grid gap-3 rounded-xl border bg-card p-4 text-card-foreground outline-none focus-visible:ring-3 focus-visible:ring-ring"
    >
      <div className="flex flex-wrap items-start gap-x-3 gap-y-2">
        <div className="min-w-0 flex-1">
          <p className="break-words font-medium">{token.name}</p>
          <p className="font-mono text-muted-foreground text-xs">
            {TOKEN_PREFIX}
            {token.prefix}…
          </p>
        </div>
        {state === "active" ? (
          <Button
            ref={button}
            variant="ghost"
            size="sm"
            aria-label={t("tokens.list.revokeLabel", { name: token.name })}
            onClick={() => {
              revoke.reset();
              setConfirming(true);
            }}
          >
            {t("tokens.list.revoke")}
          </Button>
        ) : (
          <Badge className={cn(state === "revoked" && "bg-destructive/10 text-destructive")}>
            {t(`tokens.list.state.${state}`)}
          </Badge>
        )}
      </div>
      <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
        <Detail label={t("tokens.list.scopes")}>
          <span className="flex flex-wrap gap-1">
            {token.scopes.map((scope) => (
              <Badge key={scope}>{t(`tokens.scope.${scope}`)}</Badge>
            ))}
          </span>
        </Detail>
        <Detail label={t("tokens.list.projects")}>
          {token.projectIds.length === 0
            ? t("tokens.list.allProjects")
            : projects === undefined
              ? // Without the project list only IDs would show; they would flash and mean nothing.
                t("common.loading")
              : names.join(", ")}
        </Detail>
        <Detail label={t("tokens.list.expires")}>
          {token.expiresAt ? (
            <time dateTime={token.expiresAt} title={formatDateTime(token.expiresAt, locale)}>
              {formatDate(token.expiresAt, locale)}
            </time>
          ) : (
            t("tokens.list.neverExpires")
          )}
        </Detail>
        <Detail label={t("tokens.list.lastUsed")}>
          {token.lastUsedAt ? (
            <time dateTime={token.lastUsedAt} title={formatDateTime(token.lastUsedAt, locale)}>
              {formatRelative(token.lastUsedAt, locale)}
            </time>
          ) : (
            t("tokens.list.neverUsed")
          )}
        </Detail>
        {token.revokedAt && (
          <Detail label={t("tokens.list.revokedAt")}>
            <time dateTime={token.revokedAt} title={formatDateTime(token.revokedAt, locale)}>
              {formatRelative(token.revokedAt, locale)}
            </time>
          </Detail>
        )}
      </dl>
      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        title={t("tokens.revoke.title", { name: token.name })}
        description={t("tokens.revoke.description")}
        confirmLabel={t("tokens.revoke.confirm")}
        pending={revoke.isPending}
        error={revoke.error}
        onConfirm={() => revoke.mutate()}
        onCloseAutoFocus={(event) => {
          // Focus returns to the button (not every browser focuses it on click, so the dialog would not know it).
          // Revoking removes it; then the token gets focus, otherwise it would fall to the page.
          event.preventDefault();
          (button.current?.isConnected ? button.current : item.current)?.focus();
        }}
      />
    </li>
  );
}

/**
 * Tokens of the signed-in person or (with `agentId`) of an agent, newest first; revoked and expired ones too, so the
 * list shows what existed. Projects appear by name. `label` names the list for screen readers.
 */
export function TokenList({ agentId, label }: { agentId?: string; label: string }) {
  const { t } = useTranslation();
  const tokens = useQuery(agentId ? agentTokensQuery(agentId) : tokensQuery);
  const projects = useQuery(projectsQuery);

  if (tokens.isPending) return <LoadingState rows={2} />;
  if (hardError(tokens)) {
    return <ErrorState error={tokens.error} onRetry={() => tokens.refetch()} />;
  }
  if (tokens.data.length === 0) {
    return <EmptyState title={t("tokens.list.empty")} hint={t("tokens.list.emptyHint")} />;
  }
  return (
    <ul className="grid gap-3" aria-label={label}>
      {tokens.data.map((token) => (
        <TokenItem key={token.id} token={token} agentId={agentId} projects={projects.data} />
      ))}
    </ul>
  );
}
