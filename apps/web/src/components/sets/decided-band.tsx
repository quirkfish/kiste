import type { CandidateSet } from "@kiste/api";
import { useTranslation } from "react-i18next";
import { awaitsBuild } from "@/lib/candidates";
import { formatDateTime } from "@/lib/format";

/**
 * Das schlanke Band eines entschiedenen Sets (ADR 0020): „Entschieden: #3 gewählt · Rainer · 04.11.2026, 10:12“ bzw.
 * „Entschieden: Keiner passt · … · Gründe: Stil“, darunter die Notiz als Text. Zurücknehmen gibt es nicht; eine neue
 * Entscheidung ersetzt die alte, die Knöpfe der Ansicht bleiben dafür stehen. `pick` ist die Wahl des Sets, falls die
 * Entscheidung ihre Nummer nicht nennt (das Ziel ist verborgen). Ohne Urheber (`by` leer) steht keiner da: Das war das
 * Admin-Token oder, bei alten Sets, deren Entscheidung die Migration aus Übernahmen vor #185 ableitet, unbekannt; „Admin“
 * hieße dort jemand, der es nicht war. Ist die Wahl eines Rohmaterial-Sets (`raw`) noch nicht gebaut
 * (`decision.pick.version` ist `null`), sagt das Band, dass das Asset bleibt, bis der Agent eine neue Version gebaut hat
 * (ADR 0021).
 */
export function DecidedBand({
  decision,
  pick,
  raw,
}: {
  decision: NonNullable<CandidateSet["decision"]>;
  pick: number | null;
  raw: boolean;
}) {
  const { t, i18n } = useTranslation();
  const number = decision.pick?.number ?? pick;
  const reasons = decision.reasons.map((reason) => t(`sets.reason.${reason}`)).join(", ");
  const parts = [
    decision.by?.name,
    formatDateTime(decision.at, i18n.resolvedLanguage),
    decision.kind === "none" && reasons && t("sets.decided.reasons", { list: reasons }),
  ].filter(Boolean);

  return (
    <section
      aria-label={t("sets.decided.label")}
      className="grid gap-1 rounded-xl border bg-secondary/50 px-3 py-2 text-sm"
    >
      <p className="break-words">
        <span className="font-semibold">
          {decision.kind === "picked"
            ? t("sets.decided.picked", { number })
            : t("sets.decided.none")}
        </span>
        <span className="text-muted-foreground"> · {parts.join(" · ")}</span>
      </p>
      {awaitsBuild({ raw, decision }) && (
        <p data-slot="unbuilt" className="break-words text-muted-foreground">
          {t("sets.raw.unbuilt")}
        </p>
      )}
      {decision.note.trim() !== "" && (
        <p className="whitespace-pre-wrap break-words text-muted-foreground">{decision.note}</p>
      )}
    </section>
  );
}
