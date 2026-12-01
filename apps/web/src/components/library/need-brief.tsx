import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { CopyButton } from "@/components/copy-button";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import type { AssetSearch } from "@/lib/asset-search";
import { briefText } from "@/lib/brief";

/**
 * "Nothing suitable?": a copyable brief from search text, type and selected references, to hand to an agent. The text
 * follows the search and can be edited before copying; once edited it is kept ("Reset text" returns to the template).
 * The UI starts nothing and assigns nothing.
 */
export function NeedBrief({ search, refs }: { search: AssetSearch; refs: readonly string[] }) {
  const { t } = useTranslation();
  const titleId = useId();
  const fieldId = useId();
  const [edited, setEdited] = useState<string>();
  const text =
    edited ?? briefText(t, { q: search.q, type: search.type, refs, project: search.project });

  return (
    <section
      aria-labelledby={titleId}
      className="mt-6 grid gap-4 rounded-xl border-2 border-dashed p-4 md:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]"
    >
      <div className="grid content-start gap-1.5">
        <h2 id={titleId} className="font-semibold">
          {t("library.brief.title")}
        </h2>
        <p className="text-muted-foreground text-sm">{t("library.brief.description")}</p>
      </div>
      <div className="grid gap-2">
        <label htmlFor={fieldId} className="sr-only">
          {t("library.brief.label")}
        </label>
        <Textarea
          id={fieldId}
          value={text}
          rows={5}
          onChange={(event) => setEdited(event.target.value)}
          className="mono text-xs max-lg:text-base"
        />
        <div className="flex flex-wrap items-center gap-2">
          <CopyButton text={text} label={t("library.brief.copy")} size="sm">
            {t("library.brief.copy")}
          </CopyButton>
          {edited !== undefined && (
            <Button type="button" variant="ghost" size="sm" onClick={() => setEdited(undefined)}>
              {t("library.brief.reset")}
            </Button>
          )}
        </div>
      </div>
    </section>
  );
}
