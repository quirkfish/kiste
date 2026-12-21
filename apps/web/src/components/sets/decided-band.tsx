import type { CandidateSet } from "@quirkfish/kiste-api";
import { useTranslation } from "react-i18next";
import { awaitsBuild } from "@/lib/candidates";
import { formatDateTime } from "@/lib/format";

/**
 * The slim band of a decided set (ADR 0020): "Decided: #3 picked · alex · 11/04/2026, 10:12" or
 * "Decided: none fits · … · Reasons: style", with the note as text below. There is no undo; a new decision replaces the
 * old one, and the view's buttons stay for that. `pick` is the set's pick, in case the decision does not name its
 * number (the target is hidden). Without an author (`by` empty) none is shown: it was the admin token or, for old sets
 * whose decision the migration derived from earlier takes, unknown; "Admin" would name someone who it was not. If the
 * pick of a raw set (`raw`) is not built yet (`decision.pick.version` is `null`), the band says that the asset stays
 * until the agent has built a new version (ADR 0021).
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
