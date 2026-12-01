// The library's brief ("Nothing suitable?"): a task built from the search text, type and chosen references, to be given
// to an agent. The template lives in the translations (`library.brief`); Kiste starts and assigns nothing.
import { type AssetType, HANDLE_PATTERN } from "@kiste/core";
import type { TFunction } from "i18next";

export type BriefInput = {
  q?: string;
  type?: AssetType;
  /** References `project/asset` of the chosen results. */
  refs: readonly string[];
  /** The library's project (filter); without it, that of the first reference applies. */
  project?: string;
};

/**
 * The project ends up in a command the agent runs and may come from the URL (someone else's link): it only counts if it
 * is a slug (lowercase letters, digits, `-`); otherwise the placeholder stands there.
 */
const slug = (value: string | undefined) =>
  value && HANDLE_PATTERN.test(value) ? value : undefined;

/** The brief as text, one item per line; whatever is missing is left out. */
export function briefText(t: TFunction, { q, type, refs, project }: BriefInput): string {
  const target =
    slug(project) ?? slug(refs[0]?.split("/")[0]) ?? t("library.brief.projectPlaceholder");
  return [
    q ? t("library.brief.need", { need: q }) : t("library.brief.needNone"),
    type && t("library.brief.type", { type: t(`assets.type.${type}`) }),
    refs.length > 0 && t("library.brief.refs", { refs: refs.join(", ") }),
    t("library.brief.store", { project: target }),
  ]
    .filter(Boolean)
    .join("\n");
}
