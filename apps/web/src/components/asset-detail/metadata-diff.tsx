import type { Version } from "@quirkfish/kiste-api";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Panel } from "@/components/asset-detail/panel";
import { Button } from "@/components/ui/button";
import { type DiffRow, truncate, versionDiff } from "@/lib/version-diff";

/** Values longer than this (characters) are truncated until expanded: prompts can be long. */
const SHORT = 160;

function Value({ value, full }: { value?: string; full: boolean }) {
  const { t } = useTranslation();
  if (value === undefined) {
    return (
      <>
        <span aria-hidden>–</span>
        <span className="sr-only">{t("compare.diff.missing")}</span>
      </>
    );
  }
  // Always as text, never as HTML: prompts and values come from files and agents.
  return (
    <span className="whitespace-pre-wrap break-words">
      {full || value.length <= SHORT ? value : `${truncate(value, SHORT)}…`}
    </span>
  );
}

function Row({ row }: { row: DiffRow }) {
  const { t } = useTranslation();
  const [full, setFull] = useState(false);
  const label =
    row.key === "prompt"
      ? t("assets.prompt")
      : row.key === "negativePrompt"
        ? t("assetDetail.metadata.negativePrompt")
        : t(`assetDetail.metadata.fact.${row.key}`);
  const long = [row.a, row.b].some((value) => (value?.length ?? 0) > SHORT);
  const action = t(full ? "compare.diff.less" : "compare.diff.more");

  return (
    <tr className="border-t align-top">
      <th scope="row" className="py-1.5 pr-2 text-left font-normal text-muted-foreground">
        {label}
        {long && (
          <Button
            variant="link"
            size="xs"
            className="h-auto p-0"
            // The name starts with the visible text and adds the row.
            aria-label={`${action} (${label})`}
            aria-expanded={full}
            onClick={() => setFull((on) => !on)}
          >
            {action}
          </Button>
        )}
      </th>
      <td className="px-2 py-1.5">
        <Value value={row.a} full={full} />
      </td>
      <td className="py-1.5 pl-2">
        <Value value={row.b} full={full} />
      </td>
    </tr>
  );
}

/**
 * What differs between two versions in the metadata (prompt, seed, resolution, size, format, …) as a small table: only
 * the rows with a difference. Long values are truncated and expandable. Without frame and heading; `MetadataDiff`
 * provides those.
 */
function MetadataDiffTable({ a, b }: { a: Version; b: Version }) {
  const { t, i18n } = useTranslation();
  const rows = versionDiff(a, b, i18n.resolvedLanguage);

  return rows.length === 0 ? (
    <p className="text-muted-foreground text-sm">{t("compare.diff.none")}</p>
  ) : (
    <div className="overflow-x-auto">
      <table className="w-full table-fixed text-sm">
        <thead>
          <tr className="text-left">
            <th scope="col" className="w-24 pr-2 font-normal sm:w-32">
              <span className="sr-only">{t("compare.diff.property")}</span>
            </th>
            <th scope="col" className="px-2 pb-1.5 font-medium">
              {t("assetDetail.versions.number", { number: a.number })}
            </th>
            <th scope="col" className="pb-1.5 pl-2 font-medium">
              {t("assetDetail.versions.number", { number: b.number })}
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <Row key={row.key} row={row} />
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** The metadata differences of two versions as a section of the comparison page. */
export function MetadataDiff({ a, b }: { a: Version; b: Version }) {
  const { t } = useTranslation();
  return (
    <Panel title={t("compare.diff.title")}>
      <MetadataDiffTable a={a} b={b} />
    </Panel>
  );
}
