import {
  OUTCOME_NOTE_MAX_LENGTH,
  OUTCOME_REASONS,
  type OutcomeReason,
  type SetOutcomeKind,
} from "@kiste/core";
import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { TextAreaField } from "@/components/form";
import { Button } from "@/components/ui/button";
import type { OutcomeDraft } from "@/lib/decision";

/**
 * Gründe, Notiz und bei „Keiner passt“ die Wahl, die offenen Kandidaten zu verwerfen (`rejectAll`, vorangekreuzt: Entscheidung
 * Rainer, ADR 0014). `agent` ist der Name dessen, der die Notiz liest, `openCount` die Zahl der Kandidaten ohne Markierung.
 * Die Gründe sind Schalter (`aria-pressed`) wie die Filter des Rasters. Mit `autoFocus` nimmt die Notiz beim Erscheinen den
 * Fokus (wer die Entscheidung gewählt hat, will meist gleich schreiben).
 */
export function OutcomeForm({
  kind,
  agent,
  value,
  openCount,
  onChange,
  autoFocus = false,
}: {
  kind: SetOutcomeKind;
  agent: string;
  value: OutcomeDraft;
  openCount: number;
  onChange: (value: OutcomeDraft) => void;
  autoFocus?: boolean;
}) {
  const { t } = useTranslation();
  const noteField = useRef<HTMLTextAreaElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: nur beim Erscheinen; wer tippt, behält seinen Fokus
  useEffect(() => {
    if (autoFocus) noteField.current?.focus();
  }, []);
  const toggle = (reason: OutcomeReason) =>
    onChange({
      ...value,
      reasons: value.reasons.includes(reason)
        ? value.reasons.filter((old) => old !== reason)
        : [...value.reasons, reason],
    });

  return (
    <div className="grid gap-3">
      <fieldset className="grid gap-1.5">
        <legend className="mb-1 font-medium text-sm">{t("sets.outcome.form.reasons")}</legend>
        <div className="flex flex-wrap gap-1.5">
          {OUTCOME_REASONS.map((reason) => {
            const on = value.reasons.includes(reason);
            return (
              <Button
                key={reason}
                type="button"
                size="sm"
                variant={on ? "default" : "outline"}
                className="rounded-full"
                aria-pressed={on}
                onClick={() => toggle(reason)}
              >
                {t(`sets.outcome.reason.${reason}`)}
              </Button>
            );
          })}
        </div>
      </fieldset>
      <TextAreaField
        ref={noteField}
        label={t("sets.outcome.form.note", { agent })}
        placeholder={t("sets.outcome.form.notePlaceholder", { agent, context: kind })}
        value={value.note}
        onChange={(event) => onChange({ ...value, note: event.target.value })}
        maxLength={OUTCOME_NOTE_MAX_LENGTH}
        rows={3}
      />
      {kind === "none" && openCount > 0 && (
        <label className="flex items-start gap-2 text-sm max-lg:min-h-11">
          <input
            type="checkbox"
            className="mt-0.5 size-4 shrink-0 accent-primary"
            checked={value.rejectAll}
            onChange={(event) => onChange({ ...value, rejectAll: event.target.checked })}
          />
          <span>
            {t("sets.outcome.form.rejectAll", { count: openCount })}
            <span className="block text-muted-foreground text-xs">
              {t("sets.outcome.form.rejectAllHint")}
            </span>
          </span>
        </label>
      )}
    </div>
  );
}

/**
 * Die Vorschau dessen, was der Agent liest (`kiste feedback`, `list_open_feedback`): Zeilen in Mono auf der Tinte, nur als
 * Text (nie als HTML). Die Zeilen bauen `lib/agent-reads.ts`.
 */
export function AgentReads({ agent, lines }: { agent: string; lines: readonly string[] }) {
  const { t } = useTranslation();
  return (
    <section aria-label={t("sets.outcome.form.reads", { agent })} className="grid gap-1.5">
      <p className="text-muted-foreground text-xs">
        <span className="font-medium text-foreground">
          {t("sets.outcome.form.reads", { agent })}
        </span>{" "}
        · {t("sets.outcome.form.readsHint")}
      </p>
      <pre className="mono max-h-48 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-primary p-3 text-primary-foreground text-xs leading-relaxed">
        {lines.join("\n")}
      </pre>
    </section>
  );
}
