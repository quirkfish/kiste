import type { Version } from "@kiste/api";
import { CheckIcon, CopyIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Panel } from "@/components/asset-detail/panel";
import { Button } from "@/components/ui/button";
import { copyText } from "@/lib/clipboard";
import { noticeText } from "@/lib/notices";
import {
  autoFacts,
  freeMetadata,
  metadataWarnings,
  prettyJson,
  promptOf,
} from "@/lib/version-info";

type CopyState = "idle" | "copied" | "failed";

/** Prompt hervorgehoben, mit Schaltfläche zum Kopieren. */
function Prompt({ text }: { text: string }) {
  const { t } = useTranslation();
  const [state, setState] = useState<CopyState>("idle");
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  async function copy() {
    setState((await copyText(text)) ? "copied" : "failed");
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setState("idle"), 2000);
  }

  return (
    <div className="grid gap-1.5">
      <div className="flex items-center justify-between gap-2">
        <h3 className="font-medium text-sm">{t("assets.prompt")}</h3>
        <Button variant="outline" size="xs" onClick={copy}>
          {state === "copied" ? <CheckIcon /> : <CopyIcon />}
          {t(`assetDetail.metadata.copy.${state}`)}
        </Button>
      </div>
      <p className="whitespace-pre-wrap break-words rounded-md border-primary border-l-4 bg-secondary px-3 py-2 text-sm">
        {text}
      </p>
      <span role="status" className="sr-only">
        {state === "idle" ? "" : t(`assetDetail.metadata.copy.${state}`)}
      </span>
    </div>
  );
}

/** Freies Metadatenfeld als lesbares JSON; immer als Text, nie als HTML. */
function JsonBlock({ title, value }: { title: string; value: unknown }) {
  return (
    <div className="grid gap-1.5">
      <h3 className="font-medium text-sm">{title}</h3>
      <pre className="max-h-72 overflow-auto rounded-md bg-secondary p-3 text-xs">
        {prettyJson(value)}
      </pre>
    </div>
  );
}

/**
 * Metadaten der angezeigten Version: der Prompt, die automatisch ausgelesenen Werte (F-5), dazu die
 * freien Metadaten und die Herkunft, die Agenten per API setzen, als lesbares JSON.
 */
export function MetadataPanel({ version }: { version: Version }) {
  const { t, i18n } = useTranslation();
  const { prompt, negativePrompt } = promptOf(version);
  const facts = autoFacts(version, i18n.resolvedLanguage);
  const warnings = metadataWarnings(version);
  const free = freeMetadata(version);
  const hasProvenance = Object.keys(version.provenance).length > 0;

  return (
    <Panel title={t("assetDetail.metadata.title")}>
      {prompt && <Prompt text={prompt} />}
      {negativePrompt && (
        <div className="grid gap-1.5">
          <h3 className="font-medium text-sm">{t("assetDetail.metadata.negativePrompt")}</h3>
          <p className="whitespace-pre-wrap break-words text-muted-foreground text-sm">
            {negativePrompt}
          </p>
        </div>
      )}
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 text-sm">
        {facts.map((fact) => (
          <div key={fact.key} className="contents">
            <dt className="text-muted-foreground">{t(`assetDetail.metadata.fact.${fact.key}`)}</dt>
            <dd className="break-words">{fact.value}</dd>
          </div>
        ))}
      </dl>
      {warnings.length > 0 && (
        <ul className="grid gap-1 text-amber-800 text-xs dark:text-amber-300">
          {warnings.map((warning, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: Die Liste ändert sich nur mit der Version, als Ganzes.
            <li key={i}>{noticeText(t, warning)}</li>
          ))}
        </ul>
      )}
      {free && <JsonBlock title={t("assetDetail.metadata.free")} value={free} />}
      {hasProvenance && (
        <JsonBlock title={t("assetDetail.metadata.provenance")} value={version.provenance} />
      )}
    </Panel>
  );
}
