import type { UserRef } from "@quirkfish/kiste-api";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { BotIcon, UserIcon } from "lucide-react";
import {
  type ComponentProps,
  type KeyboardEvent,
  type RefObject,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import { userSuggestionsQuery } from "@/api";
import { Textarea } from "@/components/ui/textarea";
import { useDebounced } from "@/lib/hooks";
import { insertMention, mentionTrigger } from "@/lib/mentions";
import { cn } from "@/lib/utils";

/** More suggestions do not fit on a phone screen. */
const MAX_OPTIONS = 6;

/** Like the server: handle or name starts with what was typed (case-insensitive). */
const matches = (prefix: string) => (user: UserRef) =>
  user.handle.toLowerCase().startsWith(prefix) || user.name.toLowerCase().startsWith(prefix);

/**
 * Multi-line field with @ completion: after `@` and a few letters, humans and agents whose handle or name starts that
 * way appear. Arrow up/down selects, Enter or Tab inserts `@handle`, Esc closes the list (the text stays); click or tap
 * also select. Requests follow typing only after a short pause; if they fail, a notice says so instead of an empty
 * list. Ctrl/Cmd+Enter always calls `onSubmit`, also with the list open. Esc without an open list calls `onEscape`.
 *
 * Semantics: the keyboard model of the WAI-ARIA APG combobox (list autocomplete, `aria-activedescendant`), but the
 * field keeps its native role `textbox`. `role="combobox"` is not allowed on a `<textarea>` (ARIA in HTML), and screen
 * readers treat a combobox as a single-line field. `aria-autocomplete`, `aria-controls` and `aria-activedescendant` are
 * supported on `textbox`; because not every screen reader follows `aria-activedescendant` there, a live region also
 * announces the number of suggestions and the one selected with the arrows.
 */
export function MentionTextarea({
  textareaRef,
  value,
  onChange,
  onSubmit,
  onEscape,
  project,
  ...props
}: {
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  /** Project (slug) of the asset: only those who can see it are suggested (members and agents). */
  project?: string;
  value: string;
  onChange: (value: string) => void;
  onSubmit?: () => void;
  onEscape?: () => void;
} & Omit<ComponentProps<typeof Textarea>, "value" | "onChange" | "ref">) {
  const { t } = useTranslation();
  const listId = useId();
  const [caret, setCaret] = useState(0);
  const [focused, setFocused] = useState(false);
  // Position of the `@` whose list someone closed with Esc; it stays closed until another mention starts.
  const [dismissed, setDismissed] = useState<number | null>(null);
  const [active, setActive] = useState(0);
  // Whether the arrows moved the selection since the list opened: then the live region names the selected option.
  const [moved, setMoved] = useState(false);
  const nextCaret = useRef<number | null>(null);

  const trigger = mentionTrigger(value, caret);
  const open = focused && trigger !== null && trigger.start !== dismissed;
  const prefix = (trigger?.prefix ?? "").toLowerCase();
  const debounced = useDebounced(prefix, 150);
  const users = useQuery({
    ...userSuggestionsQuery(debounced, project),
    enabled: open,
    placeholderData: keepPreviousData,
  });
  // The list follows typing immediately, the request with a delay: until it answers, the old list matches `prefix`.
  const options = open ? (users.data ?? []).filter(matches(prefix)).slice(0, MAX_OPTIONS) : [];
  const expanded = options.length > 0;
  const current = Math.min(active, options.length - 1);
  // Only an error with nothing to show: a failed refetch keeps the previous list.
  const failed = open && users.isError && options.length === 0;
  const selected = expanded ? options[current] : undefined;
  const announcement = failed
    ? t("comments.mentions.failed")
    : selected && moved
      ? t("comments.mentions.selected", {
          name: selected.name,
          handle: selected.handle,
          position: current + 1,
          count: options.length,
        })
      : expanded
        ? t("comments.mentions.count", { count: options.length })
        : "";

  // After inserting, the cursor sits after the mention; only now does the field know the new text.
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs after every text change (`value`) without reading it
  useLayoutEffect(() => {
    if (nextCaret.current === null || !textareaRef.current) return;
    textareaRef.current.setSelectionRange(nextCaret.current, nextCaret.current);
    nextCaret.current = null;
  }, [value, textareaRef]);

  function choose(user: UserRef) {
    if (!trigger) return;
    const end = textareaRef.current?.selectionStart ?? caret;
    const inserted = insertMention(value, trigger, end, user.handle);
    nextCaret.current = inserted.caret;
    setCaret(inserted.caret);
    onChange(inserted.text);
    textareaRef.current?.focus();
  }

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    // During IME composition, Enter and arrows belong to the input method.
    if (event.nativeEvent.isComposing) return;
    // Sending wins over the list: Ctrl/Cmd+Enter never inserts a suggestion.
    if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      onSubmit?.();
      return;
    }
    if (expanded) {
      const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
      if (step !== 0) {
        event.preventDefault();
        setActive((current + step + options.length) % options.length);
        setMoved(true);
        return;
      }
      const chosen = options[current];
      if (chosen && (event.key === "Enter" || event.key === "Tab") && !event.shiftKey) {
        event.preventDefault();
        choose(chosen);
        return;
      }
    }
    if (event.key === "Escape") {
      // Without a visible list (no matches), Esc goes to the editor.
      if (expanded && trigger) {
        event.preventDefault();
        setDismissed(trigger.start);
      } else {
        onEscape?.();
      }
    }
  }

  return (
    <div className="relative grid">
      <Textarea
        {...props}
        ref={textareaRef}
        // Native `textbox`, not `combobox` (see above); the list is referenced only while it is visible.
        value={value}
        aria-autocomplete="list"
        aria-controls={expanded ? listId : undefined}
        aria-activedescendant={expanded ? `${listId}-${current}` : undefined}
        onChange={(event) => {
          setCaret(event.target.selectionStart);
          setActive(0);
          setMoved(false);
          onChange(event.target.value);
        }}
        // Arrow keys and clicks move the cursor without changing the text.
        onSelect={(event) => setCaret(event.currentTarget.selectionStart)}
        onFocus={(event) => {
          setFocused(true);
          setCaret(event.currentTarget.selectionStart);
          props.onFocus?.(event);
        }}
        onBlur={(event) => {
          setFocused(false);
          props.onBlur?.(event);
        }}
        onKeyDown={onKeyDown}
      />
      <div
        id={listId}
        role="listbox"
        aria-label={t("comments.mentions.label")}
        hidden={!expanded}
        className="absolute top-full right-0 left-0 z-20 mt-1 max-h-56 overflow-y-auto rounded-lg border bg-popover p-1 text-popover-foreground text-sm shadow-md"
      >
        {options.map((user, index) => {
          const Icon = user.kind === "agent" ? BotIcon : UserIcon;
          return (
            // biome-ignore lint/a11y/useKeyWithClickEvents: keyboard via the text field (arrows, Enter); the list itself takes no focus
            <div
              key={user.id}
              id={`${listId}-${index}`}
              role="option"
              tabIndex={-1}
              aria-selected={index === current}
              // A click must not leave the field: otherwise the focus loss closes the list before the click.
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => choose(user)}
              className={cn(
                "flex min-h-9 cursor-pointer items-center gap-2 rounded-md px-2 py-1",
                index === current && "bg-secondary",
              )}
            >
              <Icon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
              <span className="min-w-0 truncate">{user.name}</span>
              <span className="min-w-0 truncate text-muted-foreground">@{user.handle}</span>
              <span className="sr-only">({t(`comments.kind.${user.kind}`)})</span>
            </div>
          );
        })}
      </div>
      {/* Visible for sighted users; screen readers hear it from the live region below. */}
      {failed && (
        <p
          aria-hidden
          className="absolute top-full right-0 left-0 z-20 mt-1 rounded-lg border bg-popover p-2 text-destructive text-sm shadow-md"
        >
          {t("comments.mentions.failed")}
        </p>
      )}
      <p role="status" className="sr-only">
        {announcement}
      </p>
    </div>
  );
}
