import type { CandidateSet } from "@kiste/api";
import { useTranslation } from "react-i18next";
import { FormError } from "@/components/form";
import { useRevokeOutcome } from "@/components/sets/use-candidates";
import { Button } from "@/components/ui/button";
import { useCan } from "@/lib/can";
import { formatDateTime } from "@/lib/format";

/**
 * Der Ausgang des Laufs am Set (ADR 0014): „Neuer Lauf gewünscht“ oder „Keiner passt“, wer es wann entschieden hat, Basis,
 * Gründe und Notiz. **Zurücknehmen** (`DELETE …/outcome`) nimmt die Entscheidung dem Agenten wieder weg; Markierungen von
 * „Alle offenen verwerfen“ bleiben. Notiz und Gründe stehen nur als Text da. „Zurücknehmen“ ist eine Entscheidung des
 * Kreislaufs und braucht `write` im Projekt des Sets (ADR 0008, F-72); den Ausgang selbst sehen alle.
 */
export function OutcomeBand({
  setId,
  project,
  outcome,
  onRevoked,
}: {
  setId: string;
  /** Projekt des Sets (Slug oder ID): Davon hängt ab, ob „Zurücknehmen“ erscheint. */
  project: string;
  outcome: NonNullable<CandidateSet["outcome"]>;
  /** Die Entscheidung ist zurückgenommen (für die Ansage). */
  onRevoked?: () => void;
}) {
  const { t, i18n } = useTranslation();
  const revoke = useRevokeOutcome(setId);
  const mayWrite = useCan(project, "write");
  // `mutateAsync`: Nach dem Auffrischen verschwindet das Band mit dem Ausgang; Rückrufe von `mutate` kämen dann nicht mehr an.
  async function withdraw() {
    try {
      await revoke.mutateAsync();
      onRevoked?.();
    } catch {
      // Der Fehler steht im Band (`revoke.error`).
    }
  }
  const numbers = outcome.basis.map((number) => `#${number}`).join(" ");
  const reasons = outcome.reasons.map((reason) => t(`sets.outcome.reason.${reason}`)).join(", ");

  return (
    <section
      aria-label={t("sets.outcome.title")}
      className="grid gap-1.5 rounded-xl border bg-muted/50 p-3 text-sm"
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <p className="font-semibold">{t(`sets.outcome.kind.${outcome.kind}`)}</p>
        <p className="text-muted-foreground">
          {t("sets.outcome.by", {
            who: outcome.by?.name ?? t("sets.outcome.admin"),
            when: formatDateTime(outcome.at, i18n.resolvedLanguage),
          })}
        </p>
        {mayWrite && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="ml-auto"
            title={t("sets.outcome.revokeHint")}
            disabled={revoke.isPending}
            onClick={() => void withdraw()}
          >
            {t("sets.outcome.revoke")}
          </Button>
        )}
      </div>
      {(numbers || reasons) && (
        <p className="mono text-muted-foreground text-xs">
          {[
            numbers && t("sets.outcome.basis", { numbers }),
            reasons && t("sets.outcome.reasons", { list: reasons }),
          ]
            .filter(Boolean)
            .join(" · ")}
        </p>
      )}
      {outcome.note.trim() !== "" && (
        <p className="whitespace-pre-wrap break-words">{outcome.note}</p>
      )}
      <FormError error={revoke.error} scope="sets.outcome" />
    </section>
  );
}
