import { COMMENT_MAX_LENGTH } from "@kiste/core";
import { type RefObject, useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { CommentBody } from "@/components/comments/comment-body";
import { CommentError } from "@/components/comments/comment-error";
import { MentionTextarea } from "@/components/comments/mention-textarea";
import { Button } from "@/components/ui/button";
import { useFocusReturn } from "@/lib/hooks";

/**
 * Formular für einen Kommentar, eine Antwort oder die Änderung eines Kommentars: Markdown mit @-Vervollständigung
 * und Vorschau. Es nimmt beim Öffnen den Fokus (`textareaRef` erlaubt, ihn später wieder dorthin zu holen). Esc
 * schließt es nur, wenn nichts zu verlieren ist (leer oder unverändert); sonst gilt „Abbrechen“. Ein Fehler von
 * `onSubmit` (`error`) steht im Formular, der Text bleibt.
 */
export function CommentEditor({
  label,
  hint,
  initial = "",
  submitLabel,
  pending,
  error,
  textareaRef,
  onSubmit,
  onCancel,
}: {
  /** Beschriftung des Textfelds. */
  label: string;
  /** Erklärung über dem Feld, z. B. zu welcher Version der Kommentar gehört. */
  hint?: string;
  initial?: string;
  submitLabel: string;
  pending: boolean;
  error: Error | null;
  textareaRef?: RefObject<HTMLTextAreaElement | null>;
  onSubmit: (body: string) => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  const [body, setBody] = useState(initial);
  const [preview, setPreview] = useState(false);
  const hintId = useId();
  const ownRef = useRef<HTMLTextAreaElement>(null);
  const ref = textareaRef ?? ownRef;
  const text = body.trim();
  const canSubmit = text.length > 0 && !pending;

  // Beim Öffnen steht der Cursor am Ende des Textes (beim Bearbeiten: hinter dem vorhandenen Kommentar).
  useEffect(() => {
    const field = ref.current;
    field?.focus();
    field?.setSelectionRange(field.value.length, field.value.length);
  }, [ref]);
  // Zurück aus der Vorschau geht es im Feld weiter.
  useFocusReturn(preview, ref);

  const submit = () => canSubmit && onSubmit(text);

  return (
    <form
      className="grid gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      {hint && (
        <p id={hintId} className="text-muted-foreground text-xs">
          {hint}
        </p>
      )}
      {preview ? (
        <fieldset className="min-h-16 min-w-0 rounded-lg border p-2.5">
          <legend className="sr-only">{t("comments.previewLabel")}</legend>
          {text ? (
            <CommentBody text={text} />
          ) : (
            <p className="text-muted-foreground text-sm">{t("comments.previewEmpty")}</p>
          )}
        </fieldset>
      ) : (
        <MentionTextarea
          textareaRef={ref}
          aria-label={label}
          aria-describedby={hint ? hintId : undefined}
          value={body}
          onChange={setBody}
          maxLength={COMMENT_MAX_LENGTH}
          readOnly={pending}
          onSubmit={submit}
          onEscape={() => (text === "" || body === initial) && onCancel()}
        />
      )}
      <CommentError error={error} />
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" disabled={!canSubmit}>
          {submitLabel}
        </Button>
        <Button type="button" variant="outline" onClick={onCancel}>
          {t("common.cancel")}
        </Button>
        <Button
          type="button"
          variant="ghost"
          className="ml-auto"
          aria-pressed={preview}
          onClick={() => setPreview(!preview)}
        >
          {t("comments.preview")}
        </Button>
      </div>
    </form>
  );
}
