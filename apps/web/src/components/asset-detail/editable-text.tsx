import { useMutation } from "@tanstack/react-query";
import { PencilIcon } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { FormError } from "@/components/form";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";

/** Ref callback: the field gets focus as soon as it appears. */
const focusOnMount = (element: HTMLElement | null) => element?.focus();

/**
 * Text edited in place: `children` shows it with an edit button, clicking it opens the input. Save with Enter
 * (single-line) or the button; Esc and Cancel discard. If `onSave` fails, the field stays open with the message.
 * Without `editable` (the role does not allow changes) only `children` is shown, without a button.
 */
export function EditableText({
  value,
  label,
  editLabel,
  multiline = false,
  maxLength,
  required = false,
  editable = true,
  onSave,
  children,
}: {
  value: string;
  /** Label of the input. */
  label: string;
  /** Label of the edit button. */
  editLabel: string;
  multiline?: boolean;
  maxLength: number;
  required?: boolean;
  editable?: boolean;
  onSave: (value: string) => Promise<unknown>;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value);
  const editButton = useRef<HTMLButtonElement>(null);
  const wasEditing = useRef(false);
  const save = useMutation({
    mutationFn: onSave,
    onSuccess: () => setEditing(false),
  });

  // After closing, focus returns to the button so keyboard and screen reader users are not lost.
  useEffect(() => {
    if (wasEditing.current && !editing) editButton.current?.focus();
    wasEditing.current = editing;
  }, [editing]);

  function open() {
    setDraft(value);
    save.reset();
    setEditing(true);
  }

  if (!editable) return <div className="min-w-0">{children}</div>;
  if (!editing) {
    return (
      <div className="flex min-w-0 items-start gap-1">
        <div className="min-w-0">{children}</div>
        <Button
          ref={editButton}
          variant="ghost"
          size="icon-sm"
          className="shrink-0"
          aria-label={editLabel}
          onClick={open}
        >
          <PencilIcon />
        </Button>
      </div>
    );
  }

  const Control = multiline ? Textarea : Input;
  const next = draft.trim();
  return (
    <form
      className="grid min-w-0 gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        // Unchanged, or empty where a value is required: nothing to save.
        if (next === value || (required && !next)) setEditing(false);
        else save.mutate(next);
      }}
      onKeyDown={(e) => e.key === "Escape" && setEditing(false)}
    >
      <Control
        ref={focusOnMount}
        aria-label={label}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        maxLength={maxLength}
        required={required}
        rows={multiline ? 4 : undefined}
      />
      <FormError error={save.error} scope="assetDetail" />
      <div className="flex gap-2">
        <Button type="submit" size="sm" disabled={save.isPending}>
          {t("common.save")}
        </Button>
        <Button type="button" variant="outline" size="sm" onClick={() => setEditing(false)}>
          {t("common.cancel")}
        </Button>
      </div>
    </form>
  );
}
