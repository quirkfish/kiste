import { useRef } from "react";
import { useTranslation } from "react-i18next";
import { CopyButton } from "@/components/copy-button";
import { Button } from "@/components/ui/button";
import { DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useFocusOnMount } from "@/lib/hooks";
import { tokenSnippets } from "@/lib/tokens";

/** Beschriftung, Kopieren und der Text selbst, der auf dem Handy seitlich scrollt statt die Seite zu verbreitern. */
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
      <pre className="overflow-x-auto rounded-md bg-secondary p-3 text-xs">
        <code>{code}</code>
      </pre>
    </div>
  );
}

/**
 * Einmalige Anzeige des neuen Tokens mit Kopieren und fertigen Schnipseln für CLI, Skripte und MCP (Claude Code). Das
 * Token steht nur hier: Der Server liefert es kein zweites Mal. Der Aufrufer hält es im Zustand und wirft es mit dem
 * Dialog weg. Der Fokus geht auf die Überschrift, damit der Screenreader „Token angelegt“ vorliest.
 */
export function TokenCreated({
  token,
  name,
  onDone,
}: {
  token: string;
  /** Name des Tokens, für die Beschriftung. */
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
