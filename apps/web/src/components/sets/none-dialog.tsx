import { OUTCOME_NOTE_MAX_LENGTH, OUTCOME_REASONS, type OutcomeReason } from "@kiste/core";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { TextAreaField } from "@/components/form";
import { Kbd } from "@/components/sets/candidate-badges";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

/** What "None fits" sends to the server: reasons in list order and the note. */
export type NoneInput = { reasons: OutcomeReason[]; note: string };

/** Dialog content; created anew on open, so every decision starts empty. */
function NoneForm({
  agent,
  pick,
  onSubmit,
}: {
  agent: string;
  pick: number | null;
  onSubmit: (input: NoneInput) => void;
}) {
  const { t } = useTranslation();
  const [reasons, setReasons] = useState<readonly OutcomeReason[]>([]);
  const [note, setNote] = useState("");
  const submit = () =>
    onSubmit({
      reasons: OUTCOME_REASONS.filter((reason) => reasons.includes(reason)),
      note: note.trim(),
    });
  const toggle = (reason: OutcomeReason) =>
    setReasons(
      reasons.includes(reason) ? reasons.filter((old) => old !== reason) : [...reasons, reason],
    );

  return (
    <>
      <DialogHeader>
        <DialogTitle>{t("sets.none.title")}</DialogTitle>
        <DialogDescription>
          {pick === null
            ? t("sets.none.description", { agent })
            : t("sets.none.descriptionPick", { agent, number: pick })}
        </DialogDescription>
      </DialogHeader>
      <form
        className="grid gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
        onKeyDown={(event) => {
          if (event.key !== "Enter" || !(event.metaKey || event.ctrlKey)) return;
          event.preventDefault();
          submit();
        }}
      >
        <fieldset className="grid gap-1.5">
          <legend className="mb-1 font-medium text-sm">{t("sets.none.reasons")}</legend>
          <div className="flex flex-wrap gap-1.5">
            {OUTCOME_REASONS.map((reason) => {
              const on = reasons.includes(reason);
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
                  {t(`sets.reason.${reason}`)}
                </Button>
              );
            })}
          </div>
        </fieldset>
        <TextAreaField
          label={t("sets.none.note", { agent })}
          placeholder={t("sets.none.notePlaceholder")}
          value={note}
          onChange={(event) => setNote(event.target.value)}
          maxLength={OUTCOME_NOTE_MAX_LENGTH}
          rows={3}
          data-none-note
        />
        <DialogFooter>
          <DialogClose asChild>
            <Button type="button" variant="outline">
              {t("common.cancel")}
            </Button>
          </DialogClose>
          <Button type="submit" aria-keyshortcuts="Control+Enter Meta+Enter">
            {t("sets.none.submit")}
            <Kbd inverse>⌘↵</Kbd>
          </Button>
        </DialogFooter>
      </form>
    </>
  );
}

/**
 * The small dialog behind **None fits …** (ADR 0020): the five reasons as toggles and the note for the agent (`agent`),
 * nothing else; no confirmation, since the action can be undone for 5 s. If there is a pick (`pick`), it says that its
 * version in the target will be rejected. The note takes focus on open; ⌘/Ctrl+Enter submits.
 */
export function NoneDialog({
  open,
  onOpenChange,
  ...props
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  agent: string;
  pick: number | null;
  onSubmit: (input: NoneInput) => void;
}) {
  const content = useRef<HTMLDivElement>(null);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        ref={content}
        className="sm:max-w-lg"
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          content.current?.querySelector<HTMLTextAreaElement>("[data-none-note]")?.focus();
        }}
      >
        <NoneForm {...props} />
      </DialogContent>
    </Dialog>
  );
}
