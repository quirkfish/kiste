import { AGENT_TOKEN_SCOPES, NAME_MAX_LENGTH, suggestHandle } from "@kiste/core";
import { type Agent, unwrap } from "@quirkfish/kiste-api";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckIcon, LoaderCircleIcon } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { AGENTS_KEY, agentsQuery, agentTokensQuery, client, TOKENS_KEY } from "@/api";
import { CopyButton } from "@/components/copy-button";
import { Field, FormError } from "@/components/form";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import {
  CLAUDE_REMOVE,
  CLIENT_NAMES,
  CONNECT_CLIENTS,
  type ConnectClient,
  connectSetup,
} from "@/lib/connect";
import { useFocusOnMount } from "@/lib/hooks";
import { linkWarnings } from "@/lib/links";
import { NEVER_PAUSE } from "@/lib/mutation-mode";
import { defaultTokenName, expiryDate, TOKEN_CREATE_TIMEOUT_MS } from "@/lib/tokens";

/** How often the dialog asks whether the agent has been in touch. */
const POLL_MS = 3000;

/** The new access: the token in plain text lives only here, in the dialog's state. */
type Connection = {
  client: ConnectClient;
  agent: Pick<Agent, "id" | "name">;
  tokenId: string;
  token: string;
};

/**
 * Connecting an AI agent in two steps (ADR 0038): choose which one, then hand it a ready-made text. It creates the agent
 * and its token together, so nobody has to know that there are two things and which of the token kinds is the right one.
 * Then it waits for the first contact and says what to do next. `children` is the trigger; admins only.
 *
 * As with `TokenDialog`, the token cannot be shown again: a click outside does not close the dialog once it is there.
 * `agentName` preselects an agent that exists but has not been in touch.
 */
export function ConnectDialog({
  children,
  agentName,
  onOpenChange,
}: {
  children: ReactNode;
  agentName?: string;
  onOpenChange?: (open: boolean) => void;
}) {
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [connection, setConnection] = useState<Connection>();

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        onOpenChange?.(next);
        setPending(false);
        if (next) setConnection(undefined);
      }}
    >
      <DialogTrigger asChild>{children}</DialogTrigger>
      <DialogContent
        className={connection ? "sm:max-w-2xl" : undefined}
        onEscapeKeyDown={(event) => {
          if (pending) event.preventDefault();
        }}
        onInteractOutside={(event) => {
          if (connection || pending) event.preventDefault();
        }}
      >
        {connection ? (
          <Instructions
            {...connection}
            onDone={() => {
              setOpen(false);
              onOpenChange?.(false);
            }}
          />
        ) : (
          <ChooseAgent
            agentName={agentName}
            onPendingChange={setPending}
            onConnected={setConnection}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

function ChooseAgent({
  agentName = CLIENT_NAMES.claude,
  onConnected,
  onPendingChange,
}: {
  agentName?: string;
  onConnected: (connection: Connection) => void;
  onPendingChange: (pending: boolean) => void;
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [kind, setKind] = useState<ConnectClient>(
    () => CONNECT_CLIENTS.find((option) => CLIENT_NAMES[option] === agentName) ?? "other",
  );
  const [name, setName] = useState(agentName);
  const agents = useQuery(agentsQuery);
  const handle = suggestHandle(name);
  const existing = agents.data?.find((agent) => agent.handle === handle);

  const connect = useMutation({
    ...NEVER_PAUSE,
    mutationFn: async () => {
      if (!handle) throw new Error("no_username");
      onPendingChange(true);
      const signal = AbortSignal.timeout(TOKEN_CREATE_TIMEOUT_MS);
      try {
        // Asked anew instead of relying on `existing`: an attempt that failed halfway may have created the agent.
        const { items } = unwrap(await client.api.GET("/agents", { signal }));
        const agent =
          items.find((item) => item.handle === handle) ??
          unwrap(await client.api.POST("/agents", { body: { handle, name: name.trim() }, signal }));
        const { id: tokenId, token } = unwrap(
          await client.api.POST("/agents/{id}/tokens", {
            params: { path: { id: agent.id } },
            body: {
              name: defaultTokenName(agent.name),
              scopes: [...AGENT_TOKEN_SCOPES],
              projects: [],
              // A year: an agent someone connected once should not stop working after a few weeks.
              expiresAt: expiryDate("365"),
            },
            signal,
          }),
        );
        // Only to the dialog, never into the mutation cache (as in `TokenForm`).
        onConnected({ client: kind, agent, tokenId, token });
      } catch (err) {
        if (signal.aborted) throw new Error("timeout");
        throw err;
      } finally {
        onPendingChange(false);
      }
    },
    // Also after an error, the agent may exist already. Not awaited: while the server hangs, so would the error message.
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: AGENTS_KEY });
      void queryClient.invalidateQueries({ queryKey: TOKENS_KEY });
    },
  });

  return (
    <>
      <DialogHeader>
        <DialogTitle>{t("connect.title")}</DialogTitle>
        <DialogDescription>{t("connect.description")}</DialogDescription>
      </DialogHeader>
      <form
        className="grid min-w-0 gap-4"
        aria-busy={connect.isPending}
        onSubmit={(event) => {
          event.preventDefault();
          connect.mutate();
        }}
      >
        <fieldset className="grid gap-2">
          <legend className="mb-1 font-medium text-sm">{t("connect.which")}</legend>
          {CONNECT_CLIENTS.map((option) => (
            <label
              key={option}
              className="flex min-h-11 items-center gap-3 rounded-lg border px-3 py-2 text-sm has-checked:border-primary has-checked:bg-secondary"
            >
              <input
                type="radio"
                name="client"
                className="size-4 shrink-0 accent-primary"
                checked={kind === option}
                onChange={() => {
                  setKind(option);
                  setName(CLIENT_NAMES[option]);
                }}
              />
              {t(`connect.client.${option}`)}
            </label>
          ))}
        </fieldset>
        <Field
          label={t("connect.name")}
          hint={
            existing
              ? t("connect.existing", { name: existing.name })
              : t("connect.nameHint", { handle: handle || "…" })
          }
          value={name}
          onChange={(event) => setName(event.target.value)}
          maxLength={NAME_MAX_LENGTH}
          required
        />
        <FormError error={connect.error} scope="connect" />
        <DialogFooter>
          <DialogClose asChild>
            <Button type="button" variant="outline" disabled={connect.isPending}>
              {t("common.cancel")}
            </Button>
          </DialogClose>
          <Button type="submit" disabled={connect.isPending}>
            {t("connect.next")}
          </Button>
        </DialogFooter>
      </form>
    </>
  );
}

function Instructions({
  client: kind,
  agent,
  tokenId,
  token,
  onDone,
}: Connection & { onDone: () => void }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const heading = useRef<HTMLDivElement>(null);
  useFocusOnMount(true, heading);
  // The address this page was opened at: the agent usually runs on the same computer as the browser.
  const server = window.location.origin;
  const setup = connectSetup(kind, server, token);
  const prompt = t(`connect.prompt.${kind}`, { setup });
  const connected = useQuery({
    ...agentTokensQuery(agent.id),
    refetchInterval: (query) =>
      query.state.data?.find((item) => item.id === tokenId)?.lastUsedAt ? false : POLL_MS,
  }).data?.find((item) => item.id === tokenId)?.lastUsedAt;
  // The lists behind the dialog say when the agent was last active.
  useEffect(() => {
    if (connected) void queryClient.invalidateQueries({ queryKey: AGENTS_KEY });
  }, [connected, queryClient]);
  // Claude Code gets in touch while it connects and needs a new session; the others only come after their restart.
  const connectedHint =
    kind === "claude" ? "connect.status.connectedHint" : "connect.status.connectedHintOther";

  return (
    <>
      <div ref={heading} tabIndex={-1} className="outline-none">
        <DialogHeader>
          <DialogTitle>{t("connect.instructions.title", { name: agent.name })}</DialogTitle>
          <DialogDescription>
            {t("connect.instructions.description", { name: agent.name })}
          </DialogDescription>
        </DialogHeader>
      </div>
      <div className="grid min-w-0 gap-2">
        <pre className="max-h-96 overflow-y-auto whitespace-pre-wrap break-words rounded-md bg-secondary p-3 text-xs select-all">
          <code>{prompt}</code>
        </pre>
        <div>
          <CopyButton text={prompt} label={t("connect.instructions.copy")} size="sm">
            {t("connect.instructions.copy")}
          </CopyButton>
        </div>
        <p className="text-muted-foreground text-xs">{t("connect.instructions.once")}</p>
        {linkWarnings(server) === "localhost" && (
          <p className="text-muted-foreground text-xs">{t("connect.instructions.localhost")}</p>
        )}
        {kind === "claude" && (
          <details className="text-sm">
            <summary className="cursor-pointer text-muted-foreground">
              {t("connect.instructions.self")}
            </summary>
            <div className="mt-2 grid gap-2">
              <pre className="whitespace-pre-wrap break-all rounded-md bg-secondary p-3 text-xs select-all">
                <code>{setup}</code>
              </pre>
              <div>
                <CopyButton text={setup} label={t("connect.instructions.copyCommand")} />
              </div>
              <p className="text-muted-foreground text-xs">
                {t("connect.instructions.replace", { command: CLAUDE_REMOVE })}
              </p>
            </div>
          </details>
        )}
      </div>
      <div role="status" className="flex items-start gap-3 rounded-lg border p-3 text-sm">
        {connected ? (
          <CheckIcon aria-hidden className="mt-0.5 size-4 shrink-0 text-primary" />
        ) : (
          <LoaderCircleIcon
            aria-hidden
            className="mt-0.5 size-4 shrink-0 text-muted-foreground motion-safe:animate-spin"
          />
        )}
        <div className="grid gap-1">
          <p className="font-medium">
            {t(connected ? "connect.status.connected" : "connect.status.waiting", {
              name: agent.name,
            })}
          </p>
          <p className="text-muted-foreground">
            {t(connected ? connectedHint : "connect.status.waitingHint", {
              name: agent.name,
            })}
          </p>
        </div>
      </div>
      <DialogFooter>
        <Button type="button" variant={connected ? "default" : "outline"} onClick={onDone}>
          {t(connected ? "connect.done" : "connect.close")}
        </Button>
      </DialogFooter>
    </>
  );
}
