import { COMMENT_MAX_LENGTH } from "@kiste/core";
import { type RefObject, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { CommentBody } from "@/components/comments/comment-body";
import { CommentError } from "@/components/comments/comment-error";
import { useCommentDrafts } from "@/components/comments/drafts";
import { MentionTextarea } from "@/components/comments/mention-textarea";
import { Button } from "@/components/ui/button";
import { useFocusReturn } from "@/lib/hooks";

/**
 * Formular für einen Kommentar, eine Antwort oder die Änderung eines Kommentars: Markdown mit @-Vervollständigung
 * und Vorschau. Es nimmt beim Öffnen den Fokus (`textareaRef` erlaubt, ihn später wieder dorthin zu holen). Esc
 * schließt es nur, wenn nichts zu verlieren ist (leer oder unverändert); sonst gilt „Abbrechen“. Ein Fehler von
 * `onSubmit` (`error`) steht im Formular, der Text bleibt.
 *
 * Mit `draftKey` steht der Text im Entwurfsspeicher des Panels (`drafts.tsx`): Baut React das Formular neu auf (der
 * Thread wandert zwischen offen und erledigt), ist der Text wieder da, und den Fokus nimmt es nur, wenn es ihn vorher
 * hatte. Wer es schließt (Abschicken, Abbrechen), löscht den Entwurf.
 */
export function CommentEditor({
  label,
  hint,
  initial = "",
  draftKey,
  submitLabel,
  pending,
  error,
  textareaRef,
  onSubmit,
  onCancel,
  project,
}: {
  /** Beschriftung des Textfelds. */
  label: string;
  /** Projekt (Slug), in dem der Kommentar steht; die @-Vorschläge beschränken sich auf seine Mitglieder und Agenten. */
  project: string;
  /** Erklärung über dem Feld, z. B. zu welcher Version der Kommentar gehört. */
  hint?: string;
  initial?: string;
  /** Schlüssel im Entwurfsspeicher (`replyDraft`, `editDraft`); ohne ihn lebt der Text nur im Formular. */
  draftKey?: string;
  submitLabel: string;
  pending: boolean;
  error: Error | null;
  textareaRef?: RefObject<HTMLTextAreaElement | null>;
  onSubmit: (body: string) => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  const drafts = useCommentDrafts();
  // Gibt es den Entwurf beim Aufbau schon, wird das Formular nur neu aufgebaut (der Thread zog um), nicht neu geöffnet.
  const [restored] = useState(() => (draftKey ? drafts.get(draftKey) : undefined));
  const [body, setBody] = useState(restored?.text ?? initial);
  const [preview, setPreview] = useState(false);
  const hintId = useId();
  const ownRef = useRef<HTMLTextAreaElement>(null);
  const ref = textareaRef ?? ownRef;
  const text = body.trim();
  const canSubmit = text.length > 0 && !pending;

  const change = (value: string) => {
    setBody(value);
    if (draftKey) drafts.set(draftKey, { text: value, focused: true });
  };

  // Beim Öffnen steht der Cursor am Ende des Textes (beim Bearbeiten: hinter dem vorhandenen Kommentar). Neu aufgebaut
  // nimmt das Formular den Fokus nur, wenn es ihn beim Abbau hatte. Das steht erst jetzt fest: Der alte Aufbau räumt
  // (und vermerkt den Fokus) nach dem Rendern des neuen auf, aber vor diesem Effekt.
  useEffect(() => {
    const field = ref.current;
    if (restored && draftKey && !drafts.get(draftKey)?.focused) return;
    field?.focus();
    field?.setSelectionRange(field.value.length, field.value.length);
  }, [ref, restored, draftKey, drafts]);

  // Der Entwurf gilt ab dem Öffnen; beim Abbau merkt er sich, ob der Fokus im Formular lag. Im Aufräumen eines Layout-
  // Effekts hängt das Formular noch im Dokument: Danach wäre der Fokus schon verloren.
  const form = useRef<HTMLFormElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: nur Auf- und Abbau, der Text kommt über `change`
  useLayoutEffect(() => {
    if (!draftKey) return;
    if (!drafts.has(draftKey)) drafts.set(draftKey, { text: initial, focused: true });
    const element = form.current;
    return () => {
      const draft = drafts.get(draftKey);
      const focused = element?.contains(document.activeElement) ?? false;
      if (draft) drafts.set(draftKey, { ...draft, focused });
    };
  }, [draftKey, drafts]);
  // Zurück aus der Vorschau geht es im Feld weiter.
  useFocusReturn(preview, ref);

  const submit = () => canSubmit && onSubmit(text);

  return (
    <form
      ref={form}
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
          project={project}
          aria-label={label}
          aria-describedby={hint ? hintId : undefined}
          value={body}
          onChange={change}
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
