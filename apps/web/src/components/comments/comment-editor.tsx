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
 * Form for a comment, a reply or an edit of a comment: Markdown with @ completion and preview. It takes focus on open
 * (`textareaRef` allows bringing it back later). Esc only closes it when nothing would be lost (empty or unchanged);
 * otherwise use "Cancel". An `onSubmit` error (`error`) shows in the form, the text stays.
 *
 * With `draftKey` the text lives in the panel's draft store (`drafts.tsx`): if React rebuilds the form (the thread moves
 * between open and resolved), the text is back, and it only takes focus if it had it before. Closing it (submit,
 * cancel) deletes the draft.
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
  /** Label of the text field. */
  label: string;
  /** Project (slug) the comment belongs to; @ suggestions are limited to its members and agents. */
  project: string;
  /** Explanation above the field, e.g. which version the comment belongs to. */
  hint?: string;
  initial?: string;
  /** Key in the draft store (`replyDraft`, `editDraft`); without it the text lives only in the form. */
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
  // If the draft already exists on mount, the form is only being rebuilt (the thread moved), not opened anew.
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

  // On open the cursor is at the end of the text (when editing: after the existing comment). When rebuilt, the form only
  // takes focus if it had it on unmount. That is only known now: the old instance cleans up (and records focus) after
  // the new one renders, but before this effect.
  useEffect(() => {
    const field = ref.current;
    if (restored && draftKey && !drafts.get(draftKey)?.focused) return;
    field?.focus();
    field?.setSelectionRange(field.value.length, field.value.length);
  }, [ref, restored, draftKey, drafts]);

  // The draft applies from opening; on unmount it remembers whether focus was in the form. In a layout effect's cleanup
  // the form is still in the document: later, focus would already be lost.
  const form = useRef<HTMLFormElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: mount and unmount only; the text arrives via `change`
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
  // Back from the preview, editing continues in the field.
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
