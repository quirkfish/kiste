import { useRef } from "react";
import { useTranslation } from "react-i18next";
import { CopyButton } from "@/components/copy-button";
import { Button } from "@/components/ui/button";
import { DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useFocusOnMount } from "@/lib/hooks";
import { tokenSnippets } from "@/lib/tokens";

/**
 * Label, copy button and the text itself. It wraps instead of scrolling sideways, and one click selects all of it: a
 * command cut off at the edge gets copied by hand only in part.
 */
function Snippet({
  title,
  hint,
  code,
  copyLabel,
}: {
  title: string;
  hint?: string;
  code: string;
  copyLabel: string;
}) {
  return (
    <div className="grid min-w-0 gap-1.5">
      <div className="flex items-center justify-between gap-2">
        <h3 className="font-medium text-sm">{title}</h3>
        <CopyButton text={code} label={copyLabel} />
      </div>
      {hint && <p className="text-muted-foreground text-xs">{hint}</p>}
      <pre className="whitespace-pre-wrap break-all rounded-md bg-secondary p-3 text-xs select-all">
        <code>{code}</code>
      </pre>
    </div>
  );
}

/**
 * One-time display of the new token with copy button and ready-made snippets for the CLI, scripts and MCP (Claude
 * Code). The token appears only here: the server never returns it a second time. The caller keeps it in state and
 * discards it with the dialog. Focus moves to the heading so the screen reader reads "Token created".
 */
export function TokenCreated({
  token,
  name,
  onDone,
}: {
  token: string;
  /** Name of the token, for the label. */
  name: string;
  onDone: () => void;
}) {
  const { t } = useTranslation();
  const heading = useRef<HTMLDivElement>(null);
  useFocusOnMount(true, heading);
  const snippets = tokenSnippets(window.location.origin, token);

  return (
    <>
      <div ref={heading} tabIndex={-1} className="outline-none">
        <DialogHeader>
          <DialogTitle>{t("tokens.created.title")}</DialogTitle>
          <DialogDescription>{t("tokens.created.description", { name })}</DialogDescription>
        </DialogHeader>
      </div>
      <div className="grid min-w-0 gap-1.5">
        <div className="flex items-center justify-between gap-2">
          <h3 className="font-medium text-sm">{t("tokens.created.token")}</h3>
          <CopyButton text={token} label={t("tokens.created.copyToken")} />
        </div>
        <code className="block break-all rounded-md bg-secondary p-3 font-mono text-sm select-all">
          {token}
        </code>
      </div>
      <Snippet
        title={t("tokens.created.login")}
        hint={t("tokens.created.loginHint")}
        code={snippets.login}
        copyLabel={t("tokens.created.copyLogin")}
      />
      <Snippet
        title={t("tokens.created.env")}
        hint={t("tokens.created.envHint")}
        code={snippets.env}
        copyLabel={t("tokens.created.copyEnv")}
      />
      <Snippet
        title={t("tokens.created.mcp")}
        hint={t("tokens.created.mcpHint")}
        code={snippets.mcp}
        copyLabel={t("tokens.created.copyMcp")}
      />
      <DialogFooter>
        <Button type="button" onClick={onDone}>
          {t("tokens.created.done")}
        </Button>
      </DialogFooter>
    </>
  );
}
