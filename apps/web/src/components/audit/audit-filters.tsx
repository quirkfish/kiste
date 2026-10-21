import { useQuery } from "@tanstack/react-query";
import { XIcon } from "lucide-react";
import { useTranslation } from "react-i18next";
import { projectsQuery } from "@/api";
import { useActionText } from "@/components/audit/audit-grid";
import { Field, SelectField } from "@/components/form";
import { Button } from "@/components/ui/button";
import {
  AUDIT_RANGES,
  type AuditSearch,
  auditGroups,
  hasAuditFilters,
  NO_AUDIT_FILTERS,
} from "@/lib/audit";
import { useDraft } from "@/lib/hooks";

const GROUPS = auditGroups();

/**
 * Filter des Audit-Logs: Projekt, Aktion (gruppiert nach Objekt, je Gruppe zuerst „Alle …“ als Präfix), Wer (Handle,
 * nach kurzer Ruhe übernommen), Zeitraum und das gesetzte Ziel als Chip. Alles steht in `search` (der Adresse); `onChange`
 * bekommt nur die Änderung.
 */
export function AuditFilters({
  search,
  onChange,
}: {
  search: AuditSearch;
  onChange: (patch: Partial<Record<keyof AuditSearch, string | undefined>>) => void;
}) {
  const { t } = useTranslation();
  const actionText = useActionText();
  const projects = useQuery(projectsQuery);
  const texts = useDraft({ actor: search.actor ?? "" }, onChange);
  // Das Projekt der Adresse bleibt wählbar, auch wenn die Liste es (noch) nicht kennt.
  const known = projects.data?.some((p) => p.slug === search.project);

  return (
    // biome-ignore lint/a11y/useSemanticElements: <search> kennt nicht jeder Browser (und jsdom nicht)
    <form
      role="search"
      aria-label={t("audit.filters.label")}
      className="mb-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4"
      onSubmit={(e) => {
        e.preventDefault();
        texts.flush();
      }}
    >
      <SelectField
        label={t("audit.filters.project")}
        value={search.project ?? ""}
        onChange={(e) => onChange({ project: e.target.value || undefined })}
      >
        <option value="">{t("audit.filters.allProjects")}</option>
        {search.project && !known && <option value={search.project}>{search.project}</option>}
        {projects.data?.map((p) => (
          <option key={p.id} value={p.slug}>
            {p.name}
          </option>
        ))}
      </SelectField>
      <SelectField
        label={t("audit.filters.action")}
        value={search.action ?? ""}
        onChange={(e) => onChange({ action: e.target.value || undefined })}
      >
        <option value="">{t("audit.filters.allActions")}</option>
        {GROUPS.map(({ prefix, actions }) => {
          const group = t(`audit.group.${prefix}`);
          return (
            <optgroup key={prefix} label={group}>
              <option value={`${prefix}.`}>{t("audit.filters.allInGroup", { group })}</option>
              {actions.map((action) => (
                <option key={action} value={action}>
                  {actionText(action)}
                </option>
              ))}
            </optgroup>
          );
        })}
      </SelectField>
      <Field
        label={t("audit.filters.actor")}
        name="actor"
        value={texts.draft.actor}
        onChange={(e) => texts.edit({ actor: e.target.value })}
        onBlur={texts.flush}
        placeholder={t("audit.filters.actorPlaceholder")}
        autoComplete="off"
        autoCapitalize="none"
        spellCheck={false}
      />
      <SelectField
        label={t("audit.filters.range")}
        value={search.range ?? ""}
        onChange={(e) => onChange({ range: e.target.value || undefined })}
      >
        <option value="">{t("audit.filters.rangeAll")}</option>
        {AUDIT_RANGES.map((range) => (
          <option key={range} value={range}>
            {t(`audit.filters.ranges.${range}`)}
          </option>
        ))}
      </SelectField>
      {hasAuditFilters(search) && (
        <div className="flex flex-wrap items-center gap-2 sm:col-span-full">
          {search.target && (
            <span className="inline-flex min-w-0 items-center gap-1 rounded-full border border-primary bg-primary py-0.5 pr-0.5 pl-3 font-medium text-primary-foreground text-sm">
              <span className="mono min-w-0 break-all">
                {t("audit.filters.target", { target: search.target })}
              </span>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                className="rounded-full text-primary-foreground hover:bg-primary-foreground/20 hover:text-primary-foreground"
                aria-label={t("audit.filters.removeTarget", { target: search.target })}
                onClick={() => onChange({ target: undefined })}
              >
                <XIcon />
              </Button>
            </span>
          )}
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => onChange(NO_AUDIT_FILTERS)}
          >
            {t("audit.filters.reset")}
          </Button>
        </div>
      )}
    </form>
  );
}
