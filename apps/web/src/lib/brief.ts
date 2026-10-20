// Der Brief der Bibliothek („Nichts Passendes dabei?“): ein Auftrag aus Suchtext, Typ und gewählten Referenzen, den man
// einem Agenten gibt. Die Vorlage steht in den Übersetzungen (`library.brief`); Kiste startet und weist nichts zu.
import { type AssetType, HANDLE_PATTERN } from "@kiste/core";
import type { TFunction } from "i18next";

export type BriefInput = {
  q?: string;
  type?: AssetType;
  /** Referenzen `projekt/asset` der gewählten Treffer. */
  refs: readonly string[];
  /** Projekt der Bibliothek (Filter); ohne es gilt das der ersten Referenz. */
  project?: string;
};

/**
 * Das Projekt steht in einem Befehl, den der Agent ausführt, und kann aus der Adresse stammen (ein fremder Link): Es zählt
 * nur, wenn es ein Slug ist (Kleinbuchstaben, Ziffern, `-`), sonst steht der Platzhalter da.
 */
const slug = (value: string | undefined) =>
  value && HANDLE_PATTERN.test(value) ? value : undefined;

/** Der Brief als Text, eine Angabe je Zeile; was fehlt, steht nicht da. */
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
