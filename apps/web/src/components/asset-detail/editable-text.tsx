import { useMutation } from "@tanstack/react-query";
import { PencilIcon } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { FormError } from "@/components/form";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";

/** Ref-Funktion: Das Feld bekommt den Fokus, sobald es erscheint. */
const focusOnMount = (element: HTMLElement | null) => element?.focus();

/**
 * Text, der direkt an Ort und Stelle bearbeitet wird: `children` zeigt ihn mit einer Schaltfläche zum
 * Bearbeiten, ein Klick darauf öffnet das Eingabefeld. Speichern per Enter (einzeilig) oder Schaltfläche,
 * Esc und Abbrechen verwerfen. Schlägt `onSave` fehl, bleibt das Feld mit der Meldung offen. Ohne `editable` (die Rolle
 * erlaubt kein Ändern) steht nur `children` da, ohne Schaltfläche.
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
  /** Beschriftung des Eingabefelds. */
  label: string;
  /** Beschriftung der Schaltfläche zum Bearbeiten. */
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

  // Nach dem Schließen geht der Fokus zurück zur Schaltfläche, damit Tastatur und Screenreader nicht verloren gehen.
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
        // Unverändert oder leer, wo ein Wert nötig ist: nichts zu speichern.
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
